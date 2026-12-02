"""Run the intake filter on one uploaded file: PASS / WARN / REJECT with reasons."""
from __future__ import annotations

import time
from pathlib import Path

from . import checks, codes
from .config import FilterConfig
from .loader import LoadError, ProjectInfo, load
from .result import FilterResult, Finding, outcome_of

FILTER_VERSION = "1.0.0"

# POC stock (DECISIONS #19). The worker passes the in-stock rows from the `materials` table instead.
DEFAULT_MATERIALS = (
    {"type": "PLA", "brand_line": "Bambu PLA Basic", "color_name": "Black", "in_stock": True},
    {"type": "PLA", "brand_line": "Bambu PLA Basic", "color_name": "White", "in_stock": True},
)


def map_filaments(project: ProjectInfo, materials) -> tuple[dict, list[Finding]]:
    """Map the filaments a 3MF actually uses onto in-stock material types."""
    stock = {str(m["type"]).upper() for m in materials if m.get("in_stock", True)}
    by_index = {f["index"]: f for f in project.filaments}
    mapping, unmappable = {}, []
    for idx in project.used_filament_indices:
        fil = by_index.get(idx)
        ftype = str(fil["type"]).upper() if fil and fil.get("type") else None
        if ftype and ftype in stock:
            mapping[str(idx)] = ftype
        else:
            unmappable.append({"index": idx, "type": fil.get("type") if fil else None,
                               "settings_id": fil.get("settings_id") if fil else None})
    findings = []
    if unmappable:
        names = ", ".join(str(u["type"] or "unknown") for u in unmappable)
        findings.append(Finding(codes.UNMAPPABLE_FILAMENT,
                                f"This project uses {names}, which we don't stock. "
                                f"We currently print in: {', '.join(sorted(stock))}.",
                                {"unmappable": unmappable, "in_stock_types": sorted(stock)}))
    if len(project.used_filament_indices) > 1:
        findings.append(Finding(codes.MULTI_COLOR_NOT_SUPPORTED,
                                f"This project uses {len(project.used_filament_indices)} filaments. We can only "
                                "print single-color right now, so the whole model will be printed in the one "
                                "color you choose.",
                                {"used_filament_indices": project.used_filament_indices}))
    return {"filament_mapping": mapping}, findings


def analyze_file(path: str | Path, cfg: FilterConfig | None = None, materials=None,
                 scale: float = 1.0, units_confirmed: bool = False, seed: int = 0) -> FilterResult:
    """Analyze an upload.

    scale: the customer-accepted unit rescale (1, 25.4 or 0.001). Applied to an in-memory copy for
        measuring only, never written back.
    units_confirmed: the customer declined a suggested rescale ("it really is that size"), so the
        units check is skipped.
    While a units warning is open, the printability checks (overhang, base contact, thin walls) are
    skipped because they'd be measured at the wrong scale. The worker re-runs the filter once the
    customer answers.
    """
    cfg = cfg or FilterConfig()
    materials = DEFAULT_MATERIALS if materials is None else materials
    t0 = time.perf_counter()
    metrics: dict = {"scale_applied": scale}
    findings: list[Finding] = []

    def done() -> FilterResult:
        return FilterResult(outcome=outcome_of(findings), findings=findings, metrics=metrics,
                            filter_version=FILTER_VERSION,
                            duration_ms=int((time.perf_counter() - t0) * 1000))

    try:
        loaded = load(Path(path), cfg)
    except LoadError as e:
        findings.append(Finding(e.code, e.message, e.details))
        return done()

    metrics.update(file_type=loaded.file_type, size_bytes=loaded.size_bytes,
                   triangle_count=loaded.triangle_count)
    if loaded.project is not None:
        p = loaded.project
        metrics.update(has_embedded_settings=p.has_embedded_settings, producer=p.producer,
                       has_custom_gcode=p.has_custom_gcode, filaments=p.filaments,
                       used_filament_indices=p.used_filament_indices)
        if p.filaments:
            m, f = map_filaments(p, materials)
            metrics.update(m)
            findings.extend(f)

    mesh = loaded.mesh
    if scale != 1.0:
        mesh = mesh.copy()
        mesh.apply_scale(scale)

    m, f = checks.validity(mesh, cfg)
    metrics.update(m)
    findings.extend(f)
    if any(x.code == codes.ZERO_OR_NEGATIVE_VOLUME for x in f):
        return done()

    if scale == 1.0 and not units_confirmed:
        m, unit_f = checks.units(mesh, cfg)
        metrics.update(m)
        findings.extend(unit_f)
    else:
        unit_f = []

    m, f = checks.build_volume(mesh, cfg)
    metrics.update(m)
    # A micrometre-scale file that fits after the suggested rescale isn't rejected: the customer
    # gets the rescale offer instead.
    rescue = any(u.code == codes.UNITS_SUSPECT_MICROMETERS and u.details.get("scaled_fits") for u in unit_f)
    if not rescue:
        findings.extend(f)

    for check in (checks.bodies, checks.self_intersections):
        m, f = check(mesh, cfg)
        metrics.update(m)
        findings.extend(f)

    if unit_f:
        metrics["printability_skipped"] = "units_unconfirmed"
        return done()

    inverted = bool(metrics.get("inverted"))
    m, f = checks.overhang_and_base(mesh, cfg, inverted=inverted)
    metrics.update(m)
    findings.extend(f)
    m, f = checks.thin_walls(mesh, cfg, inverted=inverted, seed=seed)
    metrics.update(m)
    findings.extend(f)
    return done()

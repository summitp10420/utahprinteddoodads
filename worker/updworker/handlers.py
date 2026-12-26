"""Task handlers: filter, slice, max_per_plate.

Upload status as the worker drives it (SCHEMA.md §8):
    uploaded -> filtering -> rejected                         (REJECT)
                          -> awaiting_acceptance              (units question open: no slice yet)
                          -> ready_to_slice -> slicing -> sliced | slice_failed
Customer geometry is never modified. The only transform is the customer-accepted unit rescale
(uploads.scale_applied), applied to a working copy.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import trimesh

from intake import FilterConfig, analyze_file
from intake import codes as fc

from . import specs
from .bambu import BambuSlicer, SliceError, SliceJob, footprint_area
from .repo import Repo

log = logging.getLogger(__name__)

PRINTER_MODEL = "X2D"
DEFAULT_BED = "Textured PEI Plate"


def bed_type(repo: Repo) -> str:
    """The build plate jobs are sliced for (config printer.bed_type). Bambu checks each filament
    against it: e.g. PETG/ABS can't be sliced for the Cool Plate."""
    v = repo.config_rows().get("printer.bed_type")
    return str(v) if v else DEFAULT_BED
UNIT_CODES = {fc.UNITS_SUSPECT_INCHES: "inch", fc.UNITS_SUSPECT_MICROMETERS: "um"}


class Permanent(Exception):
    """A task can never succeed (missing rows, bad data). Not retried."""


@dataclass
class Context:
    repo: Repo
    slicer: BambuSlicer
    work_dir: Path


def _storage_path(upload: dict) -> str:
    p = upload["storage_path"]
    return p[len("uploads/"):] if p.startswith("uploads/") else p  # path inside the uploads bucket


def fetch_upload(ctx: Context, upload: dict) -> Path:
    dest = ctx.work_dir / "uploads" / upload["id"] / f"original.{upload['file_type']}"
    if not (dest.exists() and dest.stat().st_size == upload["size_bytes"]):
        ctx.repo.download("uploads", _storage_path(upload), dest)
    return dest


def model_for_slicing(ctx: Context, upload: dict, src: Path) -> Path:
    """An STL in millimetres for the slicer. STL at scale 1 is used as-is; anything else is
    converted (3MF/OBJ) and/or rescaled into a working copy."""
    scale = float(upload.get("scale_applied") or 1)
    if upload["file_type"] == "stl" and scale == 1:
        return src
    dest = ctx.work_dir / "models" / f"{upload['id']}_x{scale:g}.stl"
    if not dest.exists():
        loaded = trimesh.load(src, file_type=upload["file_type"], process=True)
        mesh = loaded.to_mesh() if isinstance(loaded, trimesh.Scene) else loaded
        if scale != 1:
            mesh.apply_scale(scale)
        dest.parent.mkdir(parents=True, exist_ok=True)
        mesh.export(dest)
    return dest


# ------------------------------------------------------------------ filter

def handle_filter(ctx: Context, task: dict) -> None:
    repo = ctx.repo
    upload = repo.get_upload(task["upload_id"])
    repo.update_upload(upload["id"], {"status": "filtering"})
    local = fetch_upload(ctx, upload)
    cfg_rows = repo.config_rows()
    cfg = FilterConfig.from_config(cfg_rows)
    materials = repo.materials_in_stock()
    scale = float(upload.get("scale_applied") or 1)
    result = analyze_file(local, cfg, materials=materials, scale=scale,
                          units_confirmed=upload.get("original_units_guess") == "mm")
    d = result.to_dict()
    repo.insert_filter_result(
        {"upload_id": upload["id"], "outcome": result.outcome, "filter_version": result.filter_version,
         "scale_applied": scale, "metrics": d["metrics"], "duration_ms": result.duration_ms},
        [{k: f[k] for k in ("code", "severity", "message", "details", "requires_acceptance")} for f in d["findings"]])

    m = result.metrics
    unit_codes = [c for c in result.codes() if c in UNIT_CODES]
    guess = UNIT_CODES[unit_codes[0]] if unit_codes else (upload.get("original_units_guess") or "mm")
    if result.outcome == "reject":
        status = "rejected"
    elif unit_codes:
        status = "awaiting_acceptance"  # wait for the customer's rescale answer, then re-filter
    else:
        status = "ready_to_slice"
    repo.update_upload(upload["id"], {
        "status": status, "triangle_count": m.get("triangle_count"), "bbox_mm": m.get("bbox_mm"),
        "volume_mm3": m.get("volume_mm3"), "body_count": m.get("body_count"),
        "has_embedded_settings": bool(m.get("has_embedded_settings")), "original_units_guess": guess})
    log.info("filter %s: %s %s", upload["id"], result.outcome, ",".join(result.codes()) or "-")

    if status == "ready_to_slice":
        economy = specs.economy_material(materials, cfg_rows)
        if not economy:
            raise Permanent("no in-stock materials to quote with")
        spec = specs.economy_spec(economy["id"], needs_rotation=m.get("fit") == "rotated")
        existing = repo.find_spec(upload["id"], spec["spec_hash"])
        row = existing or repo.insert_spec({"upload_id": upload["id"], **spec})
        repo.enqueue_task("slice", upload["id"], row["id"])


# ------------------------------------------------------------------ slice

def _profiles_for(ctx: Context, spec: dict) -> tuple[dict, dict, dict, dict]:
    rows = ctx.repo.slicer_profiles(PRINTER_MODEL)
    material = ctx.repo.material(spec["material_id"])
    machine = next((r for r in rows if r["kind"] == "machine"), None)
    process = next((r for r in rows if r["kind"] == "process" and r.get("preset_key") == spec["layer_preset"]), None)
    filament = next((r for r in rows if r["id"] == material.get("filament_profile_id")), None)
    missing = [n for n, r in (("machine", machine), (f"process {spec['layer_preset']}", process),
                              ("filament", filament)) if r is None]
    if missing:
        raise Permanent(f"no active slicer profile for: {', '.join(missing)}")
    return machine, process, filament, material


def handle_slice(ctx: Context, task: dict) -> None:
    repo = ctx.repo
    if not task.get("spec_selection_id"):
        raise Permanent("slice task without spec_selection_id")
    spec = repo.get_spec(task["spec_selection_id"])
    upload = repo.get_upload(spec["upload_id"])
    if upload["status"] in ("rejected", "awaiting_acceptance"):
        log.info("slice %s skipped: upload is %s", spec["id"], upload["status"])
        return
    if spec.get("clean_supports") or spec.get("multi_color"):
        raise Permanent("clean supports / multi-color can't be sliced yet (KNOWN_BUGS KB-1)")

    existing = repo.find_slice(spec["id"])
    if existing and existing["status"] == "succeeded":
        return
    machine, process, filament, material = _profiles_for(ctx, spec)
    overrides = specs.process_overrides(spec, process.get("overrides"))
    fr = repo.latest_filter_result(upload["id"])
    orient = spec["orientation"] == "auto" or bool(fr and (fr.get("metrics") or {}).get("fit") == "rotated")
    scale = float(upload.get("scale_applied") or 1)
    bed = bed_type(repo)
    key = specs.slice_key(upload["id"], scale, machine["name"], process["name"], filament["name"],
                          {**overrides, "_bed": bed}, orient)
    settings = {
        "slicer": "bambu_studio", "machine": machine["name"], "process": process["name"],
        "filament": filament["name"], "material": f"{material['brand_line']} {material['color_name']}",
        "layer_preset": spec["layer_preset"], "infill_pct": spec["infill_pct"], "walls": spec["wall_count"],
        "supports": spec["supports"], "orientation": "auto" if orient else "as_uploaded", "scale": scale,
        "bed_type": bed,
        "overrides": overrides, "slice_key": key,
    }
    base = {"upload_id": upload["id"], "spec_selection_id": spec["id"], "printer_model": PRINTER_MODEL,
            "profile_ids": [machine["id"], process["id"], filament["id"]], "slicer": "bambu_studio"}

    # Same geometry + settings already sliced (e.g. only quantity differs): reuse it.
    cached = repo.find_slice_by_key(key)
    if cached:
        fields = {k: cached.get(k) for k in ("slicer_version", "grams_total", "grams_model", "grams_support",
                                             "print_time_s", "max_per_plate", "bbox_mm", "slicer_warnings",
                                             "sliced_3mf_path")}
        fields.update(status="succeeded", settings_used={**(cached.get("settings_used") or {}), **settings,
                                                         "reused_from": cached["id"]})
        _save_slice(repo, existing, base, fields)
        repo.update_upload(upload["id"], {"status": "sliced"})
        log.info("slice %s reused %s", spec["id"], cached["id"])
        return

    row = _save_slice(repo, existing, base, {"status": "running", "settings_used": settings, "error": None})
    repo.update_upload(upload["id"], {"status": "slicing"})
    model = model_for_slicing(ctx, upload, fetch_upload(ctx, upload))
    job = SliceJob(model=model, machine=machine["name"], process=process["name"], filament=filament["name"],
                   process_overrides=overrides, orient=orient, bed_type=bed)
    try:
        out = ctx.slicer.slice(job)
    except SliceError as e:
        attempts_left = task.get("attempts", 1) < task.get("max_attempts", 3)
        if e.retryable and attempts_left:
            repo.update_slice_result(row["id"], {"status": "queued", "error": str(e)})
            raise  # the loop marks the task failed; it is retried
        repo.update_slice_result(row["id"], {"status": "failed", "error": str(e)})
        repo.update_upload(upload["id"], {"status": "slice_failed"})
        log.warning("slice %s failed: %s", spec["id"], e)
        return

    warnings = list(out.warnings)
    cfg = repo.config_rows()
    bed = tuple((cfg.get("filter.build_volume_mm") or [256, 256])[:2])
    # Bambu's arrange spaces copies further apart when supports are enabled (a 20 mm cube: 110 per
    # plate without supports, 49 with normal, 20 with tree). If this part needed no support material,
    # count copies with supports off, since that spacing would only make room for supports that won't exist.
    arrange_job = job
    if out.grams_support == 0 and overrides.get("enable_support") == "1":
        arrange_job = SliceJob(**{**job.__dict__, "process_overrides": {**overrides, "enable_support": "0"}})
    try:
        max_n = ctx.slicer.max_per_plate(arrange_job, footprint_area(out.bbox_mm), bed)
    except SliceError as e:
        max_n = None
        warnings.append({"msg": f"could not compute copies per plate: {e}"})
    path = f"{upload['id']}/{row['id']}.3mf"
    repo.upload_file("sliced", path, out.sliced_3mf, "application/vnd.ms-package.3dmanufacturing-3dmodel+xml")
    settings.update(slicer_version=out.slicer_version, layer_height_mm=out.layer_height,
                    model_time_s=out.model_time_s, elapsed_s=out.elapsed_s)
    repo.update_slice_result(row["id"], {
        "status": "succeeded", "slicer_version": out.slicer_version, "grams_total": out.grams_total,
        "grams_model": out.grams_model, "grams_support": out.grams_support, "print_time_s": out.print_time_s,
        "max_per_plate": max_n, "bbox_mm": out.bbox_mm, "settings_used": settings, "slicer_warnings": warnings,
        "sliced_3mf_path": path, "error": None})
    repo.update_upload(upload["id"], {"status": "sliced"})
    log.info("slice %s: %.2f g, %d s, max %s per plate (%.1fs)", spec["id"], out.grams_total, out.print_time_s,
             max_n, out.elapsed_s)


def _save_slice(repo: Repo, existing: dict | None, base: dict, fields: dict) -> dict:
    if existing:
        repo.update_slice_result(existing["id"], fields)
        return {**existing, **fields}
    return repo.insert_slice_result({**base, **fields})


# ------------------------------------------------------------------ verify a new material

def test_cube(ctx: Context) -> Path:
    """A 20 mm cube used for material test slices (generated once)."""
    path = ctx.work_dir / "models" / "verify_cube_20mm.stl"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        cube = trimesh.creation.box(extents=(20, 20, 20))
        cube.apply_translation((0, 0, 10))
        cube.export(path)
    return path


def handle_verify_material(ctx: Context, task: dict) -> None:
    """Test-slice a cube with the material's filament profile. Customers only see the material
    once this succeeds (materials.verified_at)."""
    repo = ctx.repo
    if not task.get("material_id"):
        raise Permanent("verify_material task without material_id")
    material = repo.material(task["material_id"])
    rows = repo.slicer_profiles(PRINTER_MODEL)
    machine = next((r for r in rows if r["kind"] == "machine"), None)
    process = next((r for r in rows if r["kind"] == "process" and r.get("preset_key") == "economy"), None)
    filament = next((r for r in rows if r["id"] == material.get("filament_profile_id")), None)
    if not (machine and process and filament):
        repo.update_material(material["id"], {"verified_at": None, "verify_error": "no matching slicer profile rows"})
        return
    job = SliceJob(model=test_cube(ctx), machine=machine["name"], process=process["name"], filament=filament["name"],
                   process_overrides=specs.process_overrides({"infill_pct": 15, "wall_count": 2, "supports": "auto"},
                                                             process.get("overrides")),
                   bed_type=bed_type(repo))
    try:
        out = ctx.slicer.slice(job)
    except (SliceError, KeyError) as e:
        # KeyError: the profile name isn't installed in this Bambu Studio.
        repo.update_material(material["id"], {"verified_at": None, "verify_error": str(e)[:500]})
        log.warning("material %s failed verification: %s", material["id"], e)
        return
    repo.update_material(material["id"], {"verified_at": datetime.now(timezone.utc).isoformat(), "verify_error": None})
    log.info("material %s verified (%s: %.2f g cube)", material["id"], filament["name"], out.grams_total)


def publish_filament_profiles(repo: Repo, slicer: BambuSlicer, slicer_version: str | None) -> int:
    """Tell the website which filament profiles this worker can slice with (admin dropdown)."""
    from .bambu import filament_catalog
    rows = repo.slicer_profiles(PRINTER_MODEL)
    machine = next((r for r in rows if r["kind"] == "machine"), None)
    if not machine:
        return 0
    cat = filament_catalog(slicer.idx, machine["name"])
    return repo.replace_filament_profiles(PRINTER_MODEL, [
        {"printer_model": PRINTER_MODEL, "slicer": "bambu_studio", "slicer_version": slicer_version, **c} for c in cat])


# ------------------------------------------------------------------ max per plate

def handle_max_per_plate(ctx: Context, task: dict) -> None:
    """Recompute copies-per-plate for a spec's latest successful slice (normally done during slicing)."""
    repo = ctx.repo
    if not task.get("spec_selection_id"):
        raise Permanent("max_per_plate task without spec_selection_id")
    spec = repo.get_spec(task["spec_selection_id"])
    sl = repo.find_slice(spec["id"])
    if not sl or sl["status"] != "succeeded":
        raise Permanent("no successful slice to measure yet")
    upload = repo.get_upload(spec["upload_id"])
    machine, process, filament, _ = _profiles_for(ctx, spec)
    s = sl.get("settings_used") or {}
    job = SliceJob(model=model_for_slicing(ctx, upload, fetch_upload(ctx, upload)), machine=machine["name"],
                   process=process["name"], filament=filament["name"], process_overrides=s.get("overrides") or {},
                   orient=s.get("orientation") == "auto", bed_type=s.get("bed_type") or bed_type(repo))
    bed = tuple((repo.config_rows().get("filter.build_volume_mm") or [256, 256])[:2])
    n = ctx.slicer.max_per_plate(job, footprint_area(sl.get("bbox_mm")), bed)
    repo.update_slice_result(sl["id"], {"max_per_plate": n})


HANDLERS = {"filter": handle_filter, "slice": handle_slice, "max_per_plate": handle_max_per_plate,
            "verify_material": handle_verify_material}

"""Geometry checks. Each takes a mesh (already scaled, never written back) and returns
(metrics, findings). Nothing here modifies customer geometry; any re-oriented or
normal-flipped copy exists only for measuring."""
from __future__ import annotations

import itertools
import math

import numpy as np
import trimesh

from . import codes
from .config import FilterConfig
from .result import Finding

Checked = tuple[dict, list[Finding]]


def _r(x, nd=3):
    return None if x is None else round(float(x), nd)


def _dims(extents) -> list[float]:
    return [_r(v, 2) for v in extents]


# ---------------------------------------------------------------- volume / validity

def validity(mesh: trimesh.Trimesh, cfg: FilterConfig) -> Checked:
    ext = mesh.extents
    watertight = bool(mesh.is_watertight)
    winding = bool(mesh.is_winding_consistent)
    volume = float(mesh.volume) if watertight else None
    inverted = bool(watertight and winding and volume is not None and volume < 0)
    m = {"bbox_mm": _dims(ext), "watertight": watertight, "winding_consistent": winding,
         "volume_mm3": _r(abs(volume), 2) if volume is not None else None, "inverted": inverted,
         "surface_area_mm2": _r(mesh.area, 2)}
    f: list[Finding] = []
    if float(np.min(ext)) < cfg.zero_extent_mm or (volume is not None and abs(volume) < cfg.zero_volume_mm3):
        f.append(Finding(codes.ZERO_OR_NEGATIVE_VOLUME,
                         "This model has no volume (it's flat or empty), so there's nothing to print.",
                         {"bbox_mm": m["bbox_mm"], "volume_mm3": m["volume_mm3"]}))
        return m, f
    if not watertight:
        f.append(Finding(codes.NOT_WATERTIGHT_SLICER_OK,
                         "The model has holes or gaps in its surface. The slicer may repair minor defects "
                         "automatically, but small details could print differently than you expect.",
                         {"needs_slicer_confirmation": True}))
    if not winding or inverted:
        f.append(Finding(codes.INCONSISTENT_NORMALS,
                         "Some surfaces of the model face the wrong way (inside-out). The slicer usually "
                         "handles this, but the result may differ from what you expect.",
                         {"inverted": inverted, "winding_consistent": winding}))
    return m, f


# ---------------------------------------------------------------- units

def units(mesh: trimesh.Trimesh, cfg: FilterConfig) -> Checked:
    max_dim = float(np.max(mesh.extents))
    f: list[Finding] = []
    if max_dim < cfg.inch_max_dim_mm:
        scaled = mesh.extents * 25.4
        f.append(Finding(codes.UNITS_SUSPECT_INCHES,
                         f"This model is only {max_dim:.2f} mm across. If it was designed in inches, we can "
                         f"scale it ×25.4 to {_fmt(scaled)} mm.",
                         {"suggested_scale": 25.4, "scaled_bbox_mm": _dims(scaled),
                          "scaled_fits": fits(scaled, cfg.build_volume_mm)}))
    elif max_dim > cfg.micrometer_min_dim_mm:
        scaled = mesh.extents * 0.001
        f.append(Finding(codes.UNITS_SUSPECT_MICROMETERS,
                         f"This model is {max_dim:,.0f} mm across. If it was exported in micrometres, we can "
                         f"scale it ×0.001 to {_fmt(scaled)} mm.",
                         {"suggested_scale": 0.001, "scaled_bbox_mm": _dims(scaled),
                          "scaled_fits": fits(scaled, cfg.build_volume_mm)}))
    return {"max_dim_mm": _r(max_dim, 3)}, f


def _fmt(ext) -> str:
    return " × ".join(f"{v:.1f}" for v in ext)


# ---------------------------------------------------------------- build volume

def fits(extents, volume) -> bool:
    """Axis-aligned box fits in the volume in some 90° orientation."""
    v = sorted(volume)
    return all(a <= b + 1e-6 for a, b in zip(sorted(extents), v))


def _rect_fits(w: float, h: float, bw: float, bh: float) -> bool:
    """A w×h rectangle fits a bw×bh bed at some rotation (1° steps)."""
    for deg in range(0, 91):
        t = math.radians(deg)
        c, s = math.cos(t), math.sin(t)
        if w * c + h * s <= bw + 1e-6 and w * s + h * c <= bh + 1e-6:
            return True
    return False


def build_volume(mesh: trimesh.Trimesh, cfg: FilterConfig) -> Checked:
    bx, by, bz = cfg.build_volume_mm
    ext = mesh.extents
    as_uploaded = bool(ext[0] <= bx + 1e-6 and ext[1] <= by + 1e-6 and ext[2] <= bz + 1e-6)
    fit = "as_uploaded" if as_uploaded else None
    if fit is None:
        hull = mesh.convex_hull.vertices if len(mesh.vertices) > 3 else mesh.vertices
        frames = [np.eye(3)]
        try:
            to_origin, _ = trimesh.bounds.oriented_bounds(mesh)
            frames.append(np.asarray(to_origin)[:3, :3])
        except Exception:  # noqa: BLE001 - degenerate hulls; the axis-aligned frame still runs
            pass
        for frame, axis in itertools.product(frames, range(3)):
            pts = hull @ frame.T
            height = float(np.ptp(pts[:, axis]))
            if height > bz + 1e-6:
                continue
            plane = np.delete(pts, axis, axis=1)
            try:
                _, (w, h) = trimesh.bounds.oriented_bounds_2D(plane)
            except Exception:  # noqa: BLE001
                w, h = np.ptp(plane, axis=0)
            if _rect_fits(max(w, h), min(w, h), bx, by):
                fit = "rotated"
                break
    m = {"fits_as_uploaded": as_uploaded, "fit": fit}
    f = []
    if fit is None:
        f.append(Finding(codes.EXCEEDS_BUILD_VOLUME,
                         f"At {_fmt(ext)} mm this model is too big for our printer "
                         f"({bx:g} × {by:g} × {bz:g} mm) in any orientation we tried.",
                         {"bbox_mm": _dims(ext), "build_volume_mm": list(cfg.build_volume_mm)}))
    return m, f


# ---------------------------------------------------------------- bodies

def bodies(mesh: trimesh.Trimesh, cfg: FilterConfig) -> Checked:
    parts = mesh.split(only_watertight=False)
    if len(parts) <= 1:
        return {"body_count": 1, "shell_count": len(parts) or 1}, []
    boxes = [p.bounds for p in parts]
    outer = 0
    for i, b in enumerate(boxes):
        inside = any(j != i and np.all(o[0] <= b[0] + 1e-6) and np.all(b[1] <= o[1] + 1e-6)
                     and not np.allclose(o, b) for j, o in enumerate(boxes))
        outer += 0 if inside else 1  # shells inside another shell are cavities, not separate parts
    m = {"body_count": outer, "shell_count": len(parts)}
    f = []
    if outer > 1:
        f.append(Finding(codes.MULTIPLE_BODIES,
                         f"This file contains {outer} separate parts. They'll be printed together as "
                         "positioned in the file, and loose parts may need gluing or could shift.",
                         {"body_count": outer}))
    return m, f


# ---------------------------------------------------------------- self-intersections

def self_intersections(mesh: trimesh.Trimesh, cfg: FilterConfig) -> Checked:
    if len(mesh.faces) > cfg.self_intersection_max_triangles:
        return {"self_intersecting_faces": None, "self_intersection_skipped": "too_many_triangles"}, []
    try:
        import pymeshlab
    except ImportError:
        return {"self_intersecting_faces": None, "self_intersection_skipped": "pymeshlab_missing"}, []
    ms = pymeshlab.MeshSet()
    ms.add_mesh(pymeshlab.Mesh(np.asarray(mesh.vertices, dtype=np.float64),
                               np.asarray(mesh.faces, dtype=np.int32)))
    ms.apply_filter("compute_selection_by_self_intersections_per_face")
    n = int(ms.current_mesh().selected_face_number())
    f = []
    if n:
        f.append(Finding(codes.SELF_INTERSECTIONS,
                         "Parts of the model's surface pass through each other. The slicer usually merges "
                         "these, but overlapping areas can print differently than expected.",
                         {"faces": n}))
    return {"self_intersecting_faces": n}, f


# ---------------------------------------------------------------- printability

def _outward_normals(mesh: trimesh.Trimesh, inverted: bool) -> np.ndarray:
    return -mesh.face_normals if inverted else mesh.face_normals


def overhang_and_base(mesh: trimesh.Trimesh, cfg: FilterConfig, inverted: bool = False) -> Checked:
    n = _outward_normals(mesh, inverted)
    areas = mesh.area_faces
    zmin = mesh.bounds[0][2]
    tri_z = mesh.triangles[:, :, 2]
    on_bed = np.all(tri_z <= zmin + cfg.bed_tolerance_mm, axis=1) & (np.abs(n[:, 2]) > 0.99)
    contact = float(areas[on_bed].sum())
    down = -n[:, 2] > math.sin(math.radians(cfg.overhang_angle_deg))
    overhang = float(areas[down & ~on_bed].sum())
    height = float(mesh.extents[2])
    ratio = height / math.sqrt(contact) if contact > 0 else math.inf
    m = {"overhang_area_mm2": _r(overhang, 1), "base_contact_mm2": _r(contact, 1),
         "height_to_base": None if math.isinf(ratio) else _r(ratio, 2)}
    f = []
    if overhang > cfg.overhang_area_mm2:
        f.append(Finding(codes.LARGE_OVERHANG_AREA,
                         f"About {overhang:,.0f} mm² of the model hangs over empty space as uploaded. "
                         "Turn on supports or let us auto-orient it, or those areas may sag or fail.",
                         {"overhang_area_mm2": m["overhang_area_mm2"], "angle_deg": cfg.overhang_angle_deg}))
    if contact < cfg.min_base_contact_mm2 or ratio > cfg.max_height_to_base:
        f.append(Finding(codes.SMALL_BASE_CONTACT,
                         f"Only {contact:,.1f} mm² of the model touches the print bed as uploaded, so it may "
                         "come loose or tip over while printing. Auto-orient or a brim can help.",
                         {"base_contact_mm2": m["base_contact_mm2"], "height_to_base": m["height_to_base"]}))
    return m, f


def thin_walls(mesh: trimesh.Trimesh, cfg: FilterConfig, inverted: bool = False, seed: int = 0) -> Checked:
    if not trimesh.ray.has_embree and len(mesh.faces) > cfg.thin_wall_max_triangles_no_embree:
        return {"thin_wall_fraction": None, "thin_wall_skipped": "no_embree"}, []
    pts, fi = trimesh.sample.sample_surface(mesh, cfg.thin_wall_samples, seed=seed)
    n = _outward_normals(mesh, inverted)[fi]
    eps = 1e-3
    locs, ray_idx, _ = mesh.ray.intersects_location(pts - n * eps, -n, multiple_hits=False)
    if len(ray_idx) == 0:
        return {"thin_wall_fraction": None, "thin_wall_skipped": "no_hits"}, []
    thickness = np.linalg.norm(locs - pts[ray_idx], axis=1)
    frac = float(np.mean(thickness < cfg.min_wall_mm))
    m = {"thin_wall_fraction": _r(frac, 4), "wall_p05_mm": _r(np.percentile(thickness, 5), 3),
         "wall_samples": int(len(ray_idx))}
    f = []
    if frac > cfg.thin_wall_fraction:
        f.append(Finding(codes.THIN_WALLS,
                         f"About {frac:.0%} of the model is thinner than {cfg.min_wall_mm:g} mm. Very thin "
                         "areas may print weak, incomplete, or not at all.",
                         {"thin_fraction": m["thin_wall_fraction"], "min_wall_mm": cfg.min_wall_mm,
                          "wall_p05_mm": m["wall_p05_mm"]}))
    return m, f

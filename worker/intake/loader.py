"""Load an uploaded file into one trimesh.Trimesh, plus 3MF project metadata.

Raises LoadError(code, message, details) for file-level rejections so the caller
can stop before running geometry checks.
"""
from __future__ import annotations

import json
import struct
import zipfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import trimesh

from . import codes
from .config import FilterConfig


class LoadError(Exception):
    def __init__(self, code: str, message: str, details: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details or {}


@dataclass
class ProjectInfo:
    """What an uploaded 3MF tells us beyond geometry."""
    has_embedded_settings: bool = False
    producer: str | None = None
    filaments: list[dict] = field(default_factory=list)  # [{index, type, settings_id, colour}]
    used_filament_indices: list[int] = field(default_factory=list)  # 1-based
    has_custom_gcode: bool = False


@dataclass
class Loaded:
    mesh: trimesh.Trimesh
    file_type: str
    size_bytes: int
    triangle_count: int
    project: ProjectInfo | None = None


def file_type_of(path: Path) -> str:
    return path.suffix.lower().lstrip(".")


def binary_stl_triangle_count(path: Path, size: int) -> int | None:
    """Triangle count from a binary STL header, or None if it isn't a binary STL."""
    if size < 84:
        return None
    with open(path, "rb") as f:
        f.seek(80)
        (n,) = struct.unpack("<I", f.read(4))
    return n if 84 + 50 * n == size else None


def _as_list(v) -> list:
    if v is None:
        return []
    return v if isinstance(v, list) else [s for s in str(v).split(";") if s]


def read_3mf_project(path: Path) -> ProjectInfo:
    """Read Bambu/Orca (project_settings.config) or Prusa (Slic3r_PE.config) metadata from a 3MF."""
    info = ProjectInfo()
    with zipfile.ZipFile(path) as z:
        names = set(z.namelist())
        if "Metadata/project_settings.config" in names:
            info.has_embedded_settings = True
            try:
                cfg = json.loads(z.read("Metadata/project_settings.config"))
            except (json.JSONDecodeError, UnicodeDecodeError):
                cfg = {}
            types = _as_list(cfg.get("filament_type"))
            ids = _as_list(cfg.get("filament_settings_id"))
            colours = _as_list(cfg.get("filament_colour"))
            info.filaments = [{"index": i + 1, "type": t,
                               "settings_id": ids[i] if i < len(ids) else None,
                               "colour": colours[i] if i < len(colours) else None}
                              for i, t in enumerate(types)]
        elif "Metadata/Slic3r_PE.config" in names:
            info.has_embedded_settings = True
        # Machine start/end G-code is in every Bambu project and is always replaced by our machine
        # profile, so only user-inserted per-layer G-code (pauses, color changes) counts here.
        # The worker strips it before slicing (DECISIONS #3).
        info.has_custom_gcode = "Metadata/custom_gcode_per_layer.xml" in names
        model = next((n for n in ("3D/3dmodel.model",) if n in names), None)
        if model:
            root = ET.fromstring(z.read(model))
            for m in root.iter():
                if m.tag.endswith("metadata") and m.get("name") == "Application":
                    info.producer = (m.text or "").strip() or None
        if "Metadata/model_settings.config" in names:
            used: set[int] = set()
            root = ET.fromstring(z.read("Metadata/model_settings.config"))
            for obj in root.iter("object"):
                obj_ext = _extruder(obj)
                parts = obj.findall("part")
                part_exts = [e for e in (_extruder(p) for p in parts) if e]
                if part_exts:
                    used.update(part_exts)
                    if obj_ext and len(part_exts) < len(parts):
                        used.add(obj_ext)  # parts without their own extruder inherit the object's
                elif obj_ext:
                    used.add(obj_ext)
            info.used_filament_indices = sorted(used)
        if info.filaments and not info.used_filament_indices:
            info.used_filament_indices = [1]
    return info


def _extruder(el) -> int | None:
    for m in el.findall("metadata"):
        if m.get("key") == "extruder":
            try:
                return int(m.get("value"))
            except (TypeError, ValueError):
                return None
    return None


def load(path: Path, cfg: FilterConfig) -> Loaded:
    path = Path(path)
    ftype = file_type_of(path)
    if ftype not in cfg.allowed_types:
        raise LoadError(codes.BAD_FILE_TYPE,
                        f"We accept {', '.join(t.upper() for t in cfg.allowed_types)} files. "
                        f"This file is .{ftype or '(none)'}.", {"file_type": ftype})
    size = path.stat().st_size
    if size > cfg.max_file_mb * 1024 * 1024:
        raise LoadError(codes.FILE_TOO_LARGE,
                        f"The file is {size / 1048576:.1f} MB. The limit is {cfg.max_file_mb:g} MB.",
                        {"size_bytes": size, "limit_mb": cfg.max_file_mb})
    if ftype == "stl":
        n = binary_stl_triangle_count(path, size)
        if n is not None and n > cfg.max_triangles:
            raise LoadError(codes.TOO_MANY_TRIANGLES,
                            f"The model has {n:,} triangles. The limit is {cfg.max_triangles:,}.",
                            {"triangle_count": n, "limit": cfg.max_triangles})

    project = None
    try:
        if ftype == "3mf":
            if not zipfile.is_zipfile(path):
                raise ValueError("not a zip archive")
            project = read_3mf_project(path)
        # process=True merges duplicate vertices (STL stores each triangle separately), which the
        # watertight/body checks need. It doesn't fix winding or move anything.
        loaded = trimesh.load(path, file_type=ftype, process=True)
        if isinstance(loaded, trimesh.Scene):
            mesh = loaded.to_mesh() if loaded.geometry else None
        else:
            mesh = loaded
    except LoadError:
        raise
    except Exception as e:  # noqa: BLE001 - any parser failure is "unparseable"
        raise LoadError(codes.UNPARSEABLE, "We couldn't read this file. It may be damaged or not a "
                        "3D model.", {"error": f"{type(e).__name__}: {e}"[:500]}) from e
    if not isinstance(mesh, trimesh.Trimesh) or len(mesh.faces) == 0:
        raise LoadError(codes.UNPARSEABLE, "The file doesn't contain any 3D surfaces.", {})
    if not np.all(np.isfinite(mesh.vertices)):
        raise LoadError(codes.UNPARSEABLE, "The file contains invalid coordinates.", {})
    n = len(mesh.faces)
    if n > cfg.max_triangles:
        raise LoadError(codes.TOO_MANY_TRIANGLES,
                        f"The model has {n:,} triangles. The limit is {cfg.max_triangles:,}.",
                        {"triangle_count": n, "limit": cfg.max_triangles})
    return Loaded(mesh=mesh, file_type=ftype, size_bytes=size, triangle_count=n, project=project)

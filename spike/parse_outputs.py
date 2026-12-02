"""Parse slicer outputs: the sliced 3MF (slice_info.config + embedded G-code).

Usage:
    python spike/parse_outputs.py path/to/result.3mf [--density 1.24] [--diameter 1.75]
"""
from __future__ import annotations

import argparse
import json
import math
import re
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

PLA_DENSITY = 1.24  # g/cm^3
FILAMENT_DIAMETER = 1.75  # mm

_TIME_RE = re.compile(r"(\d+(?:\.\d+)?)\s*([dhms])", re.I)
_UNIT_S = {"d": 86400, "h": 3600, "m": 60, "s": 1}


def parse_duration(text: str) -> int | None:
    """'1d 2h 3m 4s' / '2h 5m' / '45s' -> seconds."""
    parts = _TIME_RE.findall(text or "")
    if not parts:
        return None
    return int(round(sum(float(n) * _UNIT_S[u.lower()] for n, u in parts)))


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def parse_slice_info(xml_text: str) -> list[dict]:
    """Parse Metadata/slice_info.config into one dict per plate."""
    root = ET.fromstring(xml_text)
    plates = []
    for plate in root.iter("plate"):
        meta = {m.get("key"): m.get("value") for m in plate.findall("metadata")}
        filaments = [
            {
                "id": f.get("id"),
                "type": f.get("type"),
                "color": f.get("color"),
                "used_m": _num(f.get("used_m")),
                "used_g": _num(f.get("used_g")),
            }
            for f in plate.findall("filament")
        ]
        plates.append({
            "index": meta.get("index"),
            "prediction_s": _num(meta.get("prediction")),
            "weight_g": _num(meta.get("weight")),
            "support_used": meta.get("support_used"),
            "metadata": meta,
            "filaments": filaments,
            "objects": [dict(o.attrib) for o in plate.findall("object")],
            "warnings": [dict(w.attrib) for w in plate.findall("warning")],
        })
    return plates


_HEADER_PATTERNS = {
    "model_printing_time_s": re.compile(r"model printing time:\s*([^;\n]+)", re.I),
    "total_estimated_time_s": re.compile(r"total estimated time:\s*([^;\n]+)", re.I),
    "estimated_time_normal_s": re.compile(r"estimated printing time \(normal mode\)\s*=\s*([^\n]+)", re.I),
}
_WEIGHT_RE = re.compile(r"total filament weight \[g\]\s*[:=]\s*([\d.,\s]+)", re.I)
_LENGTH_RE = re.compile(r"total filament length \[mm\]\s*[:=]\s*([\d.,\s]+)", re.I)
_FILAMENT_USED_G_RE = re.compile(r"filament used \[g\]\s*=\s*([\d.,\s]+)", re.I)


def _sum_list(s: str) -> float:
    return sum(float(x) for x in re.split(r"[,\s]+", s.strip()) if x)


def parse_gcode_header(text: str) -> dict:
    """Pull time and weight stats from G-code comments (Bambu and Prusa/Orca styles)."""
    out: dict = {}
    for key, rx in _HEADER_PATTERNS.items():
        m = rx.search(text)
        if m:
            out[key] = parse_duration(m.group(1))
    for key, rx in (("total_filament_g", _WEIGHT_RE), ("total_filament_mm", _LENGTH_RE),
                    ("filament_used_g", _FILAMENT_USED_G_RE)):
        m = rx.search(text)
        if m:
            out[key] = _sum_list(m.group(1))
    return out


_FEATURE_RE = re.compile(r"^;\s*(?:FEATURE:|TYPE:)\s*(.+?)\s*$", re.I)
_E_RE = re.compile(r"\bE(-?\d*\.?\d+)", re.I)


def feature_extrusion_mm(gcode: str) -> dict[str, float]:
    """Net filament length (mm) extruded per feature type.

    Handles absolute (M82) and relative (M83) extrusion and G92 E resets.
    Retract/unretract pairs cancel, so totals are net extrusion.
    """
    totals: dict[str, float] = {}
    feature = "unknown"
    relative = False
    e_pos = 0.0
    for raw in gcode.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith(";"):
            m = _FEATURE_RE.match(line)
            if m:
                feature = m.group(1)
            continue
        code = line.split(";", 1)[0].strip().upper()
        if not code:
            continue
        word = code.split()[0]
        if word == "M83":
            relative = True
        elif word == "M82":
            relative = False
        elif word == "G92":
            m = _E_RE.search(code)
            if m:
                e_pos = float(m.group(1))
        elif word in ("G0", "G1", "G2", "G3"):
            m = _E_RE.search(code)
            if not m:
                continue
            e = float(m.group(1))
            delta = e if relative else e - e_pos
            if not relative:
                e_pos = e
            totals[feature] = totals.get(feature, 0.0) + delta
    return totals


def mm_to_grams(mm: float, diameter: float = FILAMENT_DIAMETER, density: float = PLA_DENSITY) -> float:
    area_mm2 = math.pi * (diameter / 2) ** 2
    return area_mm2 * mm / 1000.0 * density  # mm^3 -> cm^3


_WASTE_WORDS = ("prime tower", "wipe", "flush", "purge")


def split_model_support(features_mm: dict[str, float], diameter: float = FILAMENT_DIAMETER,
                        density: float = PLA_DENSITY) -> dict:
    support = sum(v for k, v in features_mm.items() if "support" in k.lower())
    waste = sum(v for k, v in features_mm.items() if any(w in k.lower() for w in _WASTE_WORDS))
    total = sum(features_mm.values())
    model = total - support - waste
    g = lambda mm: round(mm_to_grams(mm, diameter, density), 3)  # noqa: E731
    return {"model_g": g(model), "support_g": g(support), "waste_g": g(waste), "total_g": g(total)}


def read_3mf(path: Path, diameter: float = FILAMENT_DIAMETER, density: float = PLA_DENSITY) -> dict:
    """Everything we can learn from a sliced 3MF."""
    result: dict = {"path": str(path), "plates": [], "gcode": {}}
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        result["entries"] = names
        if "Metadata/slice_info.config" in names:
            result["plates"] = parse_slice_info(z.read("Metadata/slice_info.config").decode("utf-8", "replace"))
        for name in names:
            if name.startswith("Metadata/") and name.endswith(".gcode"):
                text = z.read(name).decode("utf-8", "replace")
                features = feature_extrusion_mm(text)
                result["gcode"][name] = {
                    "header": parse_gcode_header(text),
                    "features_mm": {k: round(v, 2) for k, v in features.items()},
                    "split": split_model_support(features, diameter, density),
                }
    return result


def parse_result_json(data: dict) -> dict:
    """Summarize the result.json Bambu Studio's CLI writes to --outputdir.

    This is the primary source (found in Phase 0): unrounded grams per filament,
    total and model-only time, per-feature times and each object's bbox.
    The CLI's bbox keys map as width = X, depth = Y, height = Z.
    """
    plates = []
    for p in data.get("sliced_plates") or []:
        plates.append({
            "id": p.get("id"),
            "print_time_s": p.get("total_predication"),
            "model_time_s": p.get("main_predication"),
            "grams": sum(f.get("total_used_g") or 0 for f in p.get("filaments") or []),
            "filaments": [{"id": f.get("id"), "filament_id": f.get("filament_id"),
                           "used_g": f.get("total_used_g")} for f in p.get("filaments") or []],
            "objects": [{"name": o.get("name"),
                         "size_mm": [o["bbox"].get("width"), o["bbox"].get("depth"), o["bbox"].get("height")]}
                        for o in p.get("objects") or [] if "bbox" in o],
            "feature_times_s": p.get("feature_type_times") or {},
            "warning": p.get("warning_message") or "",
        })
    return {
        "return_code": data.get("return_code"),
        "error": data.get("error_string"),
        "plates": plates,
        "print_time_s": sum(p["print_time_s"] or 0 for p in plates) if plates else None,
        "grams_total": round(sum(p["grams"] for p in plates), 4) if plates else None,
    }


def instances_per_plate(path: Path) -> list[int]:
    """Count object instances on each plate of a (possibly unsliced) 3MF, from model_settings.config."""
    with zipfile.ZipFile(path) as z:
        if "Metadata/model_settings.config" not in z.namelist():
            return []
        root = ET.fromstring(z.read("Metadata/model_settings.config"))
    return [len(plate.findall("model_instance")) for plate in root.iter("plate")]


def summarize(info: dict) -> dict:
    """Collapse a read_3mf() result to the numbers the quote needs."""
    plates = info.get("plates") or []
    # slice_info.config rounds weight to 0.01 g, so a tiny part can read 0.00; None only if absent.
    time_s = sum(p["prediction_s"] or 0 for p in plates) if plates else None
    grams = sum(p["weight_g"] or 0 for p in plates) if plates else None
    split = {"model_g": 0.0, "support_g": 0.0, "waste_g": 0.0, "total_g": 0.0}
    for g in info.get("gcode", {}).values():
        for k in split:
            split[k] += g["split"][k]
        if time_s is None:
            h = g["header"]
            time_s = h.get("total_estimated_time_s") or h.get("estimated_time_normal_s")
        if grams is None:
            grams = g["header"].get("total_filament_g") or g["header"].get("filament_used_g")
    return {
        "plates": len(plates),
        "print_time_s": time_s,
        "grams_total": grams,
        "gcode_split_g": {k: round(v, 3) for k, v in split.items()} if info.get("gcode") else None,
        "warnings": [w for p in plates for w in p["warnings"]],
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file", type=Path)
    ap.add_argument("--density", type=float, default=PLA_DENSITY)
    ap.add_argument("--diameter", type=float, default=FILAMENT_DIAMETER)
    ap.add_argument("--full", action="store_true", help="print everything, not just the summary")
    args = ap.parse_args()
    info = read_3mf(args.file, args.diameter, args.density)
    print(json.dumps(info if args.full else summarize(info), indent=2))


if __name__ == "__main__":
    main()

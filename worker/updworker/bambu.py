"""Bambu Studio CLI wrapper (findings in spike/FINDINGS.md).

- Profiles must be flattened (the CLI doesn't resolve `inherits`; unflattened -> 0 g).
- The CLI writes result.json to --outputdir: grams, times, object bbox, error string.
- Exit codes: 0 ok, -50 model off the plate / too big, -100 slicing failed, 0xC0000005 crash.
- Copies per plate: arrange N clones without --slice and count instances on plate 1.
"""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
import time
import uuid
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

PLA_DENSITY = 1.26
MAX_CLONES = 400  # quantity cap per order line; arranging more is pointless
FILAMENT_DIAMETER = 1.75
CHAIN_KEYS = ("inherits", "include")


class SliceError(Exception):
    """Slicer failed for this model/settings. `retryable` is True for timeouts and crashes."""

    def __init__(self, message: str, *, retryable: bool = False, returncode: int | None = None):
        super().__init__(message)
        self.retryable = retryable
        self.returncode = returncode


# ------------------------------------------------------------------ profiles

def _as_list(v) -> list:
    if v is None or v == "":
        return []
    return v if isinstance(v, list) else [s for s in str(v).split(";") if s]


class ProfileIndex:
    """Bambu system profiles by kind and name, with inherits/include flattening."""

    def __init__(self, root: Path):
        self.root = Path(root)
        self.paths: dict[str, dict[str, Path]] = {}
        for kind in ("machine", "process", "filament"):
            self.paths[kind] = {}
            for p in sorted((self.root / kind).rglob("*.json")):
                try:
                    name = json.loads(p.read_text(encoding="utf-8")).get("name") or p.stem
                except (json.JSONDecodeError, UnicodeDecodeError):
                    continue
                self.paths[kind][name] = p
        self._flat: dict[tuple[str, str], dict] = {}

    def flatten(self, kind: str, name: str, _seen: tuple = ()) -> dict:
        key = (kind, name)
        if key in self._flat:
            return dict(self._flat[key])
        if name in _seen:
            raise ValueError(f"profile inheritance cycle at {name}")
        if name not in self.paths.get(kind, {}):
            raise KeyError(f"{kind} profile not found: {name!r}")
        own = json.loads(self.paths[kind][name].read_text(encoding="utf-8"))
        merged: dict = {}
        if own.get("inherits"):
            merged.update(self.flatten(kind, own["inherits"], _seen + (name,)))
        for inc in _as_list(own.get("include")):
            merged.update(self.flatten(kind, inc, _seen + (name,)))
        merged.update({k: v for k, v in own.items() if k not in CHAIN_KEYS})
        merged["name"] = name
        # Selectable or not is a property of the file itself, not inherited (bases say "false").
        merged["instantiation"] = own.get("instantiation", "true")
        self._flat[key] = merged
        return dict(merged)


def filament_catalog(idx: ProfileIndex, machine: str) -> list[dict]:
    """User-selectable filament profiles compatible with `machine` (what the admin can offer)."""
    out = []
    for name in sorted(idx.paths.get("filament", {})):
        try:
            flat = idx.flatten("filament", name)
        except (KeyError, ValueError):
            continue
        if str(flat.get("instantiation", "true")).lower() == "false":
            continue
        if machine not in _as_list(flat.get("compatible_printers")):
            continue
        first = lambda k: (_as_list(flat.get(k)) or [None])[0]  # noqa: E731
        ftype = first("filament_type")
        def num(v):
            try:
                return float(v)
            except (TypeError, ValueError):
                return None
        out.append({"name": name, "filament_type": ftype, "vendor": first("filament_vendor"),
                    "density_g_cm3": num(first("filament_density")), "cost_per_kg": num(first("filament_cost")),
                    "is_support": str(first("filament_is_support") or "0") == "1" or "support" in name.lower()})
    return out


def write_profile(idx: ProfileIndex, kind: str, name: str, overrides: dict, cache_dir: Path) -> Path:
    """Flattened profile + overrides, written once per unique content."""
    data = idx.flatten(kind, name)
    if overrides:
        data.update({k: (str(v) if not isinstance(v, list) else v) for k, v in overrides.items()})
    blob = json.dumps(data, sort_keys=True).encode()
    path = cache_dir / f"{kind}_{hashlib.sha256(blob).hexdigest()[:16]}.json"
    if not path.exists():
        cache_dir.mkdir(parents=True, exist_ok=True)
        path.write_bytes(blob)
    return path


# ------------------------------------------------------------------ parsing

_FEATURE_RE = re.compile(r"^;\s*(?:FEATURE:|TYPE:)\s*(.+?)\s*$", re.I)
_E_RE = re.compile(r"\bE(-?\d*\.?\d+)", re.I)
_WASTE_WORDS = ("prime tower", "wipe", "flush", "purge")


def feature_extrusion_mm(gcode: str) -> dict[str, float]:
    """Net filament length extruded per G-code feature (handles M82/M83, G92)."""
    totals: dict[str, float] = {}
    feature, relative, e_pos = "unknown", False, 0.0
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
            if m:
                e = float(m.group(1))
                totals[feature] = totals.get(feature, 0.0) + (e if relative else e - e_pos)
                if not relative:
                    e_pos = e
    return totals


def support_fraction(features_mm: dict[str, float]) -> float:
    """Share of extruded filament that went into supports (0..1)."""
    total = sum(v for v in features_mm.values() if v > 0)
    if total <= 0:
        return 0.0
    support = sum(v for k, v in features_mm.items() if "support" in k.lower() and v > 0)
    return support / total


def read_sliced_3mf(path: Path) -> dict:
    """Slicer version, support share and warnings from an exported, sliced 3MF."""
    out: dict = {"slicer_version": None, "support_fraction": 0.0, "plate_warnings": []}
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        if "Metadata/slice_info.config" in names:
            root = ET.fromstring(z.read("Metadata/slice_info.config"))
            for item in root.iter("header_item"):
                if item.get("key") == "X-BBL-Client-Version":
                    out["slicer_version"] = _version(item.get("value", ""))
            for w in root.iter("warning"):
                out["plate_warnings"].append(dict(w.attrib))
        feats: dict[str, float] = {}
        for n in names:
            if n.startswith("Metadata/") and n.endswith(".gcode"):
                for k, v in feature_extrusion_mm(z.read(n).decode("utf-8", "replace")).items():
                    feats[k] = feats.get(k, 0.0) + v
        out["support_fraction"] = support_fraction(feats)
    return out


def _version(v: str) -> str:
    """'02.09.02.62' -> '2.9.2.62'."""
    try:
        return ".".join(str(int(p)) for p in v.split("."))
    except ValueError:
        return v


def instances_per_plate(path: Path) -> list[int]:
    with zipfile.ZipFile(path) as z:
        if "Metadata/model_settings.config" not in z.namelist():
            return []
        root = ET.fromstring(z.read("Metadata/model_settings.config"))
    return [len(p.findall("model_instance")) for p in root.iter("plate")]


# ------------------------------------------------------------------ slicing

@dataclass
class SliceJob:
    model: Path  # STL in mm (already rescaled if the customer accepted a rescale)
    machine: str
    process: str
    filament: str
    process_overrides: dict = field(default_factory=dict)
    orient: bool = False
    bed_type: str | None = None  # e.g. "Textured PEI Plate"; the CLI defaults to Cool Plate, which refuses PETG/ABS


@dataclass
class SliceOutput:
    grams_total: float
    grams_model: float
    grams_support: float
    print_time_s: int
    model_time_s: int | None
    bbox_mm: list[float] | None
    layer_height: float | None
    infill_pct: float | None
    wall_loops: int | None
    slicer_version: str | None
    warnings: list
    sliced_3mf: Path
    elapsed_s: float
    command: list[str]


class BambuSlicer:
    def __init__(self, exe: Path, profiles_dir: Path, work_dir: Path, timeout_s: int = 600, keep_runs: int = 50):
        self.exe = Path(exe)
        self.idx = ProfileIndex(profiles_dir)
        self.work_dir = Path(work_dir)
        self.cache = self.work_dir / "profiles"
        self.runs = self.work_dir / "runs"
        self.timeout_s = timeout_s
        self.keep_runs = keep_runs

    def _profiles(self, job: SliceJob) -> tuple[Path, Path, Path]:
        return (write_profile(self.idx, "machine", job.machine, {}, self.cache),
                write_profile(self.idx, "process", job.process, job.process_overrides, self.cache),
                write_profile(self.idx, "filament", job.filament, {}, self.cache))

    def _run_dir(self, label: str) -> Path:
        d = self.runs / f"{time.strftime('%Y%m%d-%H%M%S')}-{label}-{uuid.uuid4().hex[:6]}"
        d.mkdir(parents=True)
        self._prune()
        return d

    def _prune(self) -> None:
        dirs = sorted((p for p in self.runs.iterdir() if p.is_dir()), key=lambda p: p.name)
        for old in dirs[:-self.keep_runs] if len(dirs) > self.keep_runs else []:
            shutil.rmtree(old, ignore_errors=True)

    def _exec(self, cmd: list[str], run_dir: Path) -> tuple[int, dict | None, float]:
        t0 = time.perf_counter()
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=self.timeout_s,
                                  encoding="utf-8", errors="replace", cwd=run_dir)
        except subprocess.TimeoutExpired as e:
            raise SliceError(f"slicer timed out after {self.timeout_s}s", retryable=True) from e
        elapsed = time.perf_counter() - t0
        rj = run_dir / "result.json"
        result = None
        if rj.exists():
            try:
                result = json.loads(rj.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                result = None
        rc = proc.returncode
        if rc > 0x7FFFFFFF:  # Windows reports negative exit codes as large unsigned numbers
            rc -= 1 << 32
        return rc, result, elapsed

    def slice(self, job: SliceJob) -> SliceOutput:
        machine, process, filament = self._profiles(job)
        run_dir = self._run_dir("slice")
        cmd = [str(self.exe), "--debug", "2", "--slice", "0",
               "--load-settings", f"{machine};{process}", "--load-filaments", str(filament),
               "--outputdir", str(run_dir), "--export-3mf", "result.3mf"]
        if job.orient:
            cmd += ["--orient", "1", "--arrange", "1"]
        if job.bed_type:
            cmd += ["--curr-bed-type", job.bed_type]
        cmd.append(str(job.model))
        rc, result, elapsed = self._exec(cmd, run_dir)
        err = (result or {}).get("error_string")
        if rc != 0 or result is None:
            crashed = result is None
            raise SliceError(f"slicer {'crashed' if crashed else 'failed'} (exit {rc}): {err or 'no result.json'}",
                             retryable=crashed, returncode=rc)
        plates = result.get("sliced_plates") or []
        if len(plates) != 1:
            raise SliceError(f"expected 1 plate, slicer produced {len(plates)}", returncode=rc)
        p = plates[0]
        grams = sum(f.get("total_used_g") or 0 for f in p.get("filaments") or [])
        time_s = p.get("total_predication") or 0
        if grams <= 0 or time_s <= 0:  # KNOWN_BUGS KB-4: never a free quote
            raise SliceError(f"slicer reported {grams} g / {time_s} s", returncode=rc)
        sliced = run_dir / "result.3mf"
        if not sliced.exists():
            raise SliceError("slicer did not write result.3mf", returncode=rc)
        meta = read_sliced_3mf(sliced)
        bbox = None
        objs = p.get("objects") or []
        if objs:
            b = objs[0].get("bbox") or {}
            bbox = [round(b.get("width", 0), 3), round(b.get("depth", 0), 3), round(b.get("height", 0), 3)]
        support_g = round(grams * meta["support_fraction"], 3)
        warn = [w for w in [p.get("warning_message")] if w] + meta["plate_warnings"]
        return SliceOutput(
            grams_total=round(grams, 4), grams_model=round(grams - support_g, 4), grams_support=support_g,
            print_time_s=int(round(time_s)), model_time_s=int(round(p["main_predication"])) if p.get("main_predication") else None,
            bbox_mm=bbox, layer_height=round(result["layer_height"], 3) if result.get("layer_height") else None,
            infill_pct=result.get("sparse_infill_density"), wall_loops=result.get("wall_loops"),
            slicer_version=meta["slicer_version"], warnings=warn, sliced_3mf=sliced, elapsed_s=round(elapsed, 1),
            command=cmd)

    def max_per_plate(self, job: SliceJob, footprint_mm2: float, bed_mm: tuple[float, float]) -> int:
        """How many copies fit on one plate. Arranges more than can fit and counts plate 1."""
        bed_area = bed_mm[0] * bed_mm[1]
        n = max(2, min(int(bed_area / max(footprint_mm2, 1.0) * 1.5) + 2, MAX_CLONES))
        machine, process, filament = self._profiles(job)
        while True:
            run_dir = self._run_dir("arrange")
            cmd = [str(self.exe), "--debug", "2", "--arrange", "1", "--clone-objects", str(n),
                   "--load-settings", f"{machine};{process}", "--load-filaments", str(filament),
                   "--outputdir", str(run_dir), "--export-3mf", "arranged.3mf"]
            if job.orient:
                cmd += ["--orient", "1"]
            if job.bed_type:
                cmd += ["--curr-bed-type", job.bed_type]
            cmd.append(str(job.model))
            rc, _, _ = self._exec(cmd, run_dir)
            out = run_dir / "arranged.3mf"
            if rc != 0 or not out.exists():
                raise SliceError(f"arrange failed (exit {rc})", retryable=rc not in (-50, -100), returncode=rc)
            counts = instances_per_plate(out)
            if not counts:
                raise SliceError("arrange produced no plates")
            # Everything fitting on plate 1 means the true maximum may be higher: try more copies.
            if len(counts) > 1 or n >= MAX_CLONES:
                return counts[0]
            n = min(n * 2, MAX_CLONES)


def footprint_area(bbox_mm: list[float] | None) -> float:
    if not bbox_mm:
        return 100.0
    return max(bbox_mm[0] * bbox_mm[1], 1.0)

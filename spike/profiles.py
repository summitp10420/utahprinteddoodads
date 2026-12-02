"""Find and flatten Bambu Studio system profiles for the X2D.

Bambu's system profiles (resources/profiles/BBL/{machine,process,filament})
form inheritance chains via "inherits" (and sometimes "include"). The CLI may
need standalone JSON, so this module resolves each chain into one dict.

Usage:
    python spike/profiles.py --list [--printer X2D] [--nozzle 0.4]
    python spike/profiles.py --export spike/out/profiles [--printer X2D]

Env overrides: BAMBU_PROFILES_DIR
"""
from __future__ import annotations

import argparse
import json
import os
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_PROFILES_DIR = Path(r"C:\Program Files\Bambu Studio\resources\profiles\BBL")
KINDS = ("machine", "process", "filament")
CHAIN_KEYS = ("inherits", "include")

# Process presets the quote form maps to. First match wins.
LAYER_PRESETS: dict[str, list[str]] = {
    # The X2D 0.4 nozzle has no 0.28 mm system process; 0.24mm Standard is the coarsest.
    "draft_024": ["0.24mm Standard", "0.24mm Draft", "0.24mm"],
    "standard_020": ["0.20mm Standard", "0.20mm Strength", "0.20mm"],
    "fine_012": ["0.12mm Fine", "0.12mm High Quality", "0.12mm"],
}


def profiles_dir() -> Path:
    return Path(os.environ.get("BAMBU_PROFILES_DIR", DEFAULT_PROFILES_DIR))


def _load(path: Path) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _as_list(v) -> list:
    if v is None or v == "":
        return []
    if isinstance(v, list):
        return v
    # Some profiles store lists as ';'-joined strings.
    return [s for s in str(v).split(";") if s]


@dataclass
class ProfileIndex:
    root: Path
    paths: dict[str, dict[str, Path]] = field(default_factory=dict)  # kind -> name -> path
    types: dict[str, dict[str, str]] = field(default_factory=dict)  # kind -> name -> "type" field
    _flat: dict[tuple[str, str], dict] = field(default_factory=dict)

    @classmethod
    def scan(cls, root: Path | None = None) -> "ProfileIndex":
        root = Path(root or profiles_dir())
        if not root.is_dir():
            raise FileNotFoundError(f"Profiles folder not found: {root} (set BAMBU_PROFILES_DIR)")
        idx = cls(root=root)
        for kind in KINDS:
            idx.paths[kind] = {}
            idx.types[kind] = {}
            folder = root / kind
            if not folder.is_dir():
                continue
            for p in sorted(folder.rglob("*.json")):
                try:
                    data = _load(p)
                except (json.JSONDecodeError, UnicodeDecodeError):
                    continue
                name = data.get("name") or p.stem
                idx.paths[kind][name] = p
                idx.types[kind][name] = str(data.get("type", kind))
        return idx

    def names(self, kind: str) -> list[str]:
        return sorted(self.paths.get(kind, {}))

    def flatten(self, kind: str, name: str, _seen: tuple[str, ...] = ()) -> dict:
        """Resolve inherits/include chains. Child values override parent values."""
        key = (kind, name)
        if key in self._flat:
            return dict(self._flat[key])
        if name in _seen:
            raise ValueError(f"Inheritance cycle: {' -> '.join(_seen + (name,))}")
        if name not in self.paths.get(kind, {}):
            raise KeyError(f"{kind} profile not found: {name!r}")
        own = _load(self.paths[kind][name])
        merged: dict = {}
        parent = own.get("inherits")
        if parent:
            merged.update(self.flatten(kind, parent, _seen + (name,)))
        for inc in _as_list(own.get("include")):
            merged.update(self.flatten(kind, inc, _seen + (name,)))
        merged.update({k: v for k, v in own.items() if k not in CHAIN_KEYS})
        merged["name"] = name
        # Whether a preset is user-selectable is a property of the file itself, not its parents
        # (abstract bases say "false"; leaves normally say "true").
        merged["instantiation"] = own.get("instantiation", "true")
        self._flat[key] = merged
        return dict(merged)

    # ---- lookups -----------------------------------------------------------

    def machines(self, printer_hint: str, nozzle: str | None = None) -> list[str]:
        out = []
        for name, typ in self.types.get("machine", {}).items():
            if typ != "machine":  # skip "machine_model" descriptors
                continue
            if printer_hint.lower() not in name.lower():
                continue
            if nozzle and f"{nozzle} nozzle" not in name:
                continue
            if "template" in name.lower():  # G-code template fragments, not printers
                continue
            out.append(name)
        return sorted(out)

    def compatible(self, kind: str, machine_name: str) -> list[str]:
        """Leaf (instantiable) profiles of `kind` whose compatible_printers lists the machine."""
        out = []
        for name in self.names(kind):
            try:
                flat = self.flatten(kind, name)
            except (KeyError, ValueError):
                continue
            if str(flat.get("instantiation", "true")).lower() == "false":
                continue
            if machine_name in _as_list(flat.get("compatible_printers")):
                out.append(name)
        return out

    def find_process(self, machine_name: str, preset_key: str) -> str | None:
        candidates = self.compatible("process", machine_name)
        for prefix in LAYER_PRESETS[preset_key]:
            for name in candidates:
                if name.startswith(prefix):
                    return name
        return None

    def find_filament(self, machine_name: str, contains: str = "Bambu PLA Basic") -> str | None:
        for name in self.compatible("filament", machine_name):
            if contains.lower() in name.lower():
                return name
        return None


def build_volume(machine: dict) -> dict:
    """Summarize the bed/height fields we care about from a flattened machine profile."""
    keys = ["printable_area", "printable_height", "extruder_printable_area", "extruder_printable_height",
            "nozzle_diameter", "nozzle_type", "extruder_type", "printer_model", "printer_variant",
            "bed_exclude_area", "extruder_variant_list", "physical_extruder_map"]
    return {k: machine[k] for k in keys if k in machine}


def export(idx: ProfileIndex, machine: str, out: Path) -> dict[str, Path]:
    """Write flattened machine + process presets + PLA filament to `out`. Returns label -> path."""
    out.mkdir(parents=True, exist_ok=True)
    written: dict[str, Path] = {}

    def dump(label: str, kind: str, name: str) -> None:
        path = out / f"{label}.json"
        with open(path, "w", encoding="utf-8") as f:
            json.dump(idx.flatten(kind, name), f, indent=2)
        written[label] = path

    dump("machine", "machine", machine)
    for key in LAYER_PRESETS:
        name = idx.find_process(machine, key)
        if name:
            dump(f"process_{key}", "process", name)
    fil = idx.find_filament(machine)
    if fil:
        dump("filament_pla_basic", "filament", fil)
    with open(out / "manifest.json", "w", encoding="utf-8") as f:
        json.dump({"machine": machine, "files": {k: str(v) for k, v in written.items()},
                   "source_names": {k: _load(v).get("name") for k, v in written.items()}}, f, indent=2)
    return written


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--profiles", type=Path, default=None, help="BBL profiles folder")
    ap.add_argument("--printer", default="X2D")
    ap.add_argument("--nozzle", default="0.4")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--export", type=Path, metavar="DIR")
    args = ap.parse_args()

    idx = ProfileIndex.scan(args.profiles)
    machines = idx.machines(args.printer, args.nozzle)
    if not machines:
        print(f"No machine profile matching {args.printer!r} / {args.nozzle} nozzle in {idx.root}")
        all_hits = [n for n in idx.names("machine") if args.printer.lower() in n.lower()]
        print("Machine names containing the hint:", all_hits or "(none)")
        raise SystemExit(1)
    machine = machines[0]

    if args.list or not args.export:
        print("Machines:", *machines, sep="\n  ")
        print(f"\nUsing: {machine}")
        print("Build volume fields:", json.dumps(build_volume(idx.flatten("machine", machine)), indent=2))
        for key in LAYER_PRESETS:
            print(f"Process {key}: {idx.find_process(machine, key)}")
        print("Filament PLA Basic:", idx.find_filament(machine))
        print("\nAll compatible processes:", *idx.compatible("process", machine), sep="\n  ")
    if args.export:
        for label, path in export(idx, machine, args.export).items():
            print(f"wrote {label}: {path}")


if __name__ == "__main__":
    main()

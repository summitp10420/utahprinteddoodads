"""Run the intake filter over real files in worker/tests/realworld/ (gitignored). See KNOWN_BUGS KB-8.

    python worker/tests/run_realworld.py [folder]

Optional expectations: put `expected.json` in the folder, e.g. {"bracket.stl": "pass", "broken.stl": "reject"}.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from intake import analyze_file  # noqa: E402

KEYS = ("bbox_mm", "triangle_count", "thin_wall_fraction", "overhang_area_mm2", "base_contact_mm2", "body_count")


def main() -> None:
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "realworld"
    if not folder.is_dir():
        raise SystemExit(f"Put real model files in {folder} first.")
    exp_file = folder / "expected.json"
    expected = json.loads(exp_file.read_text(encoding="utf-8")) if exp_file.exists() else {}
    rows, mismatches = [], 0
    for p in sorted(folder.iterdir()):
        if p.name == "expected.json" or p.is_dir():
            continue
        r = analyze_file(p)
        want = expected.get(p.name)
        flag = "" if want in (None, r.outcome) else f"  <-- expected {want}"
        mismatches += bool(flag)
        print(f"{r.outcome:6s} {p.name:40s} {','.join(r.codes()) or '-':60s} {r.duration_ms:6d} ms{flag}")
        rows.append({"file": p.name, "outcome": r.outcome, "codes": r.codes(), "expected": want,
                     "metrics": {k: r.metrics.get(k) for k in KEYS}})
    out = folder / "results.json"
    out.write_text(json.dumps(rows, indent=2, default=str), encoding="utf-8")
    print(f"\n{len(rows)} files, {mismatches} mismatches. Details in {out}")


if __name__ == "__main__":
    main()

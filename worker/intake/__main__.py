"""python -m intake FILE [--scale 25.4] [--full]   (run from the worker/ folder)"""
from __future__ import annotations

import argparse
import json

from . import analyze_file


def main() -> None:
    ap = argparse.ArgumentParser(prog="python -m intake", description=__doc__)
    ap.add_argument("file")
    ap.add_argument("--scale", type=float, default=1.0)
    ap.add_argument("--full", action="store_true", help="include all metrics")
    args = ap.parse_args()
    r = analyze_file(args.file, scale=args.scale)
    out = r.to_dict()
    if not args.full:
        out = {"outcome": r.outcome, "findings": [f"{f.severity}: {f.code}: {f.message}" for f in r.findings],
               "duration_ms": r.duration_ms}
    print(json.dumps(out, indent=2, default=str))


if __name__ == "__main__":
    main()

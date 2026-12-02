"""Phase 0 spike: run Bambu Studio's CLI over a matrix of slice cases.

Usage (from the repo root, venv active):
    python spike/make_test_models.py
    python spike/slice_spike.py                 # all cases
    python spike/slice_spike.py --only cube_std # one case
    python spike/slice_spike.py --dry-run       # print commands only
    python spike/slice_spike.py --help-only     # just save the CLI --help text

Outputs (gitignored) in spike/out/:
    cli_help.txt          the installed CLI's --help output (check flag names here)
    profiles/             flattened X2D profiles (from profiles.py) + per-case variants
    runs/<case>/          per-case outputs, stdout/stderr logs, result.json if written
    results.json/.md      summary of every case

Many CLI details are educated guesses (see docs/STATUS.md "Unknowns"). Expect to
edit CASES / build_command() after reading cli_help.txt and the first logs.

Env overrides: BAMBU_STUDIO_EXE, BAMBU_PROFILES_DIR
"""
from __future__ import annotations

import argparse
import json
import os
import shlex
import subprocess
import sys
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import parse_outputs  # noqa: E402
import profiles as prof  # noqa: E402

DEFAULT_EXE = Path(r"C:\Program Files\Bambu Studio\bambu-studio.exe")
OUT = HERE / "out"


@dataclass
class Case:
    id: str
    model: str
    preset: str = "standard_020"  # key in profiles.LAYER_PRESETS
    process_overrides: dict = field(default_factory=dict)
    flags: list[str] = field(default_factory=list)  # extra CLI flags
    filaments: int = 1  # how many filament slots to load (2 = clean supports experiment)
    expect_fail: bool = False
    note: str = ""


# Bambu process keys (string values, as in the profile JSON):
#   sparse_infill_density "15%", wall_loops "2", enable_support "0|1",
#   support_type "normal(auto)|tree(auto)", support_filament / support_interface_filament "0|1|2"
CASES: list[Case] = [
    Case("cube_std", "cube_20mm.stl", note="CORE CASE: must work"),
    Case("cube_draft_028", "cube_20mm.stl", preset="draft_028"),
    Case("cube_fine_012", "cube_20mm.stl", preset="fine_012"),
    Case("cube_infill40_walls4", "cube_20mm.stl",
         process_overrides={"sparse_infill_density": "40%", "wall_loops": "4"}),
    Case("t_supports_none", "overhang_t.stl", process_overrides={"enable_support": "0"}),
    Case("t_supports_auto", "overhang_t.stl",
         process_overrides={"enable_support": "1", "support_type": "normal(auto)"}),
    Case("t_supports_tree", "overhang_t.stl",
         process_overrides={"enable_support": "1", "support_type": "tree(auto)"}),
    Case("t_autoorient", "overhang_t.stl", flags=["--orient", "1", "--arrange", "1"],
         process_overrides={"enable_support": "1", "support_type": "tree(auto)"}),
    Case("cube_copies_4", "cube_20mm.stl", flags=["--clone-objects", "4", "--arrange", "1"],
         note="flag name unverified; check cli_help.txt"),
    Case("t_clean_supports", "overhang_t.stl", filaments=2,
         process_overrides={"enable_support": "1", "support_type": "tree(auto)",
                            "support_filament": "2", "support_interface_filament": "2"},
         note="EXPERIMENTAL: support material from 2nd filament/nozzle"),
    Case("cylinder_timing", "cylinder_d30_h80.stl"),
    Case("tiny_inch_cube", "tiny_inch_cube.stl"),
    Case("two_bodies", "two_bodies.stl"),
    Case("too_big", "too_big_300mm.stl", expect_fail=True, note="should fail cleanly"),
]


def bambu_exe() -> Path:
    return Path(os.environ.get("BAMBU_STUDIO_EXE", DEFAULT_EXE))


def write_variant(base: Path, overrides: dict, dest: Path) -> Path:
    data = json.loads(base.read_text(encoding="utf-8"))
    if overrides:
        data.update(overrides)
        data["name"] = f"{data.get('name', 'process')} (spike {dest.stem})"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return dest


def build_command(exe: Path, case: Case, machine: Path, process: Path, filament: Path,
                  model: Path, run_dir: Path) -> list[str]:
    filaments = ";".join([str(filament)] * case.filaments)
    return [
        str(exe),
        "--debug", "2",
        "--slice", "0",  # 0 = all plates
        "--load-settings", f"{machine};{process}",
        "--load-filaments", filaments,
        "--outputdir", str(run_dir),
        "--export-3mf", "result.3mf",
        *case.flags,
        str(model),
    ]


def prepare_profiles(profile_root: Path | None, out: Path) -> dict[str, Path]:
    manifest = out / "manifest.json"
    if manifest.exists():
        files = json.loads(manifest.read_text(encoding="utf-8"))["files"]
        return {k: Path(v) for k, v in files.items()}
    idx = prof.ProfileIndex.scan(profile_root)
    machines = idx.machines("X2D", "0.4")
    if not machines:
        raise SystemExit("No X2D 0.4 nozzle machine profile found. Run: python spike/profiles.py --list")
    return prof.export(idx, machines[0], out)


def run_case(case: Case, exe: Path, files: dict[str, Path], models: Path, timeout: int,
             dry_run: bool) -> dict:
    run_dir = OUT / "runs" / case.id
    run_dir.mkdir(parents=True, exist_ok=True)
    result: dict = {"case": asdict(case), "ok": False}

    process_base = files.get(f"process_{case.preset}")
    if not process_base or "machine" not in files or "filament_pla_basic" not in files:
        result["error"] = f"missing profile(s): process_{case.preset} / machine / filament_pla_basic"
        return result
    process = write_variant(process_base, case.process_overrides, OUT / "profiles" / "variants" / f"{case.id}.json")
    model = models / case.model
    cmd = build_command(exe, case, files["machine"], process, files["filament_pla_basic"], model, run_dir)
    result["command"] = subprocess.list2cmdline(cmd) if os.name == "nt" else shlex.join(cmd)
    if dry_run:
        result["dry_run"] = True
        return result

    for old in run_dir.glob("*.3mf"):
        old.unlink()
    t0 = time.perf_counter()
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                              encoding="utf-8", errors="replace")
        result["returncode"] = proc.returncode
        (run_dir / "stdout.txt").write_text(proc.stdout or "", encoding="utf-8")
        (run_dir / "stderr.txt").write_text(proc.stderr or "", encoding="utf-8")
    except subprocess.TimeoutExpired:
        result["error"] = f"timeout after {timeout}s"
    result["elapsed_s"] = round(time.perf_counter() - t0, 1)

    rj = run_dir / "result.json"
    if rj.exists():
        try:
            result["cli_result"] = json.loads(rj.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            result["cli_result_raw"] = rj.read_text(encoding="utf-8", errors="replace")[:4000]

    threemfs = sorted(run_dir.glob("*.3mf"))
    if threemfs:
        info = parse_outputs.read_3mf(threemfs[0])
        (run_dir / "parsed.json").write_text(json.dumps(info, indent=2), encoding="utf-8")
        result["summary"] = parse_outputs.summarize(info)
        result["ok"] = bool(result["summary"].get("print_time_s"))
    if case.expect_fail:
        result["ok"] = not result["ok"]  # a clean failure is the pass condition
    return result


def save_help(exe: Path) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    try:
        proc = subprocess.run([str(exe), "--help"], capture_output=True, text=True, timeout=120,
                              encoding="utf-8", errors="replace")
        text = (proc.stdout or "") + (proc.stderr or "")
    except (OSError, subprocess.TimeoutExpired) as e:
        text = f"failed to run --help: {e}"
    if not text.strip():
        text = ("(--help printed nothing. bambu-studio.exe is a GUI app and may not write to the console. "
                "Check %APPDATA%\\BambuStudio\\log\\ for CLI logs, or try running from cmd.exe.)")
    (OUT / "cli_help.txt").write_text(text, encoding="utf-8")
    print(f"Saved CLI help to {OUT / 'cli_help.txt'} ({len(text)} chars)")


def write_markdown(results: list[dict], path: Path) -> None:
    lines = ["| case | ok | rc | elapsed s | plates | time s | grams | model g | support g | note |",
             "|---|---|---|---|---|---|---|---|---|---|"]
    for r in results:
        s = r.get("summary") or {}
        split = s.get("gcode_split_g") or {}
        note = r.get("error") or r["case"].get("note", "")
        lines.append("| {} | {} | {} | {} | {} | {} | {} | {} | {} | {} |".format(
            r["case"]["id"], "✅" if r["ok"] else "❌", r.get("returncode", ""), r.get("elapsed_s", ""),
            s.get("plates", ""), s.get("print_time_s", ""), s.get("grams_total", ""),
            split.get("model_g", ""), split.get("support_g", ""), note))
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--exe", type=Path, default=None)
    ap.add_argument("--profiles", type=Path, default=None, help="BBL system profiles folder")
    ap.add_argument("--models", type=Path, default=OUT / "models")
    ap.add_argument("--only", nargs="*", help="case ids to run")
    ap.add_argument("--timeout", type=int, default=900)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--help-only", action="store_true")
    ap.add_argument("--refresh-profiles", action="store_true", help="re-export flattened profiles")
    args = ap.parse_args()

    exe = args.exe or bambu_exe()
    if not args.dry_run and not exe.exists():
        raise SystemExit(f"Bambu Studio not found at {exe} (set BAMBU_STUDIO_EXE or pass --exe)")
    if not args.dry_run:
        save_help(exe)
    if args.help_only:
        return

    prof_out = OUT / "profiles"
    if args.refresh_profiles and (prof_out / "manifest.json").exists():
        (prof_out / "manifest.json").unlink()
    files = prepare_profiles(args.profiles, prof_out)
    print("Profiles:", json.dumps({k: str(v) for k, v in files.items()}, indent=2))

    if not args.models.is_dir():
        raise SystemExit(f"No models at {args.models}. Run: python spike/make_test_models.py")
    cases = [c for c in CASES if not args.only or c.id in args.only]
    results = []
    for case in cases:
        print(f"\n=== {case.id} ===")
        r = run_case(case, exe, files, args.models, args.timeout, args.dry_run)
        print(r.get("command", ""))
        if not args.dry_run:
            print(f"ok={r['ok']} rc={r.get('returncode')} elapsed={r.get('elapsed_s')}s "
                  f"summary={json.dumps(r.get('summary'))} {r.get('error', '')}")
        results.append(r)

    (OUT / "results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    write_markdown(results, OUT / "results.md")
    print(f"\nWrote {OUT / 'results.json'} and {OUT / 'results.md'}")


if __name__ == "__main__":
    main()

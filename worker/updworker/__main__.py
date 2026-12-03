"""Utah Printed Doodads desktop worker.

Run from the worker/ folder:
    python -m updworker check        # settings, Bambu Studio, database reachable (changes nothing)
    python -m updworker run          # work until stopped (Ctrl+C)
    python -m updworker run --once   # work until the queue is empty, then exit
"""
from __future__ import annotations

import argparse
import ctypes
import logging
import logging.handlers
import sys
from pathlib import Path

from .bambu import BambuSlicer
from .handlers import Context, publish_filament_profiles
from .loop import Runner
from .repo import RepoError, SupabaseRepo
from .settings import VERSION, Settings


def exe_version(path: Path) -> str | None:
    """File version of a Windows executable (e.g. '2.9.2.62'), or None."""
    if sys.platform != "win32" or not path.exists():
        return None
    try:
        ver = ctypes.windll.version
        size = ver.GetFileVersionInfoSizeW(str(path), None)
        buf = ctypes.create_string_buffer(size)
        ver.GetFileVersionInfoW(str(path), 0, size, buf)
        ptr, n = ctypes.c_void_p(), ctypes.c_uint()
        ver.VerQueryValueW(buf, "\\", ctypes.byref(ptr), ctypes.byref(n))
        info = ctypes.cast(ptr, ctypes.POINTER(ctypes.c_uint32 * 13)).contents
        ms, ls = info[2], info[3]
        return f"{ms >> 16}.{ms & 0xFFFF}.{ls >> 16}.{ls & 0xFFFF}"
    except Exception:  # noqa: BLE001
        return None


def setup_logging(work_dir: Path, verbose: bool) -> None:
    (work_dir / "logs").mkdir(parents=True, exist_ok=True)
    fmt = logging.Formatter("%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    root = logging.getLogger()
    root.setLevel(logging.DEBUG if verbose else logging.INFO)
    console = logging.StreamHandler()
    console.setFormatter(fmt)
    fileh = logging.handlers.RotatingFileHandler(work_dir / "logs" / "worker.log", maxBytes=5_000_000,
                                                 backupCount=5, encoding="utf-8")
    fileh.setFormatter(fmt)
    root.handlers[:] = [console, fileh]
    logging.getLogger("httpx").setLevel(logging.WARNING)


def cmd_check(s: Settings) -> int:
    problems = s.problems()
    print(f"worker {s.worker_id} v{VERSION} on {s.hostname}")
    print(f"Bambu Studio: {s.bambu_exe} ({exe_version(s.bambu_exe) or 'version unknown'})")
    print(f"Supabase:     {s.supabase_url or '(not set)'}")
    if not problems:
        try:
            repo = SupabaseRepo(s.supabase_url, s.service_role_key)
            cfg = repo.config_rows()
            mats = repo.materials_in_stock()
            profiles = repo.slicer_profiles("X2D")
            print(f"Database OK:  {len(cfg)} config keys, {len(mats)} in-stock materials, {len(profiles)} X2D profiles")
        except RepoError as e:
            problems.append(f"database: {e}")
    for p in problems:
        print(f"PROBLEM: {p}")
    print("OK" if not problems else f"{len(problems)} problem(s)")
    return 1 if problems else 0


def main() -> int:
    ap = argparse.ArgumentParser(prog="python -m updworker", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("check")
    run = sub.add_parser("run")
    run.add_argument("--once", action="store_true", help="exit when the queue is empty")
    run.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args()

    s = Settings.from_env()
    if args.cmd == "check":
        return cmd_check(s)

    setup_logging(s.work_dir, args.verbose)
    problems = s.problems()
    if problems:
        for p in problems:
            logging.error(p)
        return 1
    repo = SupabaseRepo(s.supabase_url, s.service_role_key)
    slicer = BambuSlicer(s.bambu_exe, s.bambu_profiles, s.work_dir, s.slice_timeout_s, s.keep_runs)
    version = exe_version(s.bambu_exe)
    try:
        n = publish_filament_profiles(repo, slicer, version)
        logging.info("published %d filament profiles", n)
    except Exception as e:  # noqa: BLE001 - the admin dropdown can wait; quoting can't
        logging.warning("could not publish filament profiles: %s", e)
    Runner(s, repo, Context(repo=repo, slicer=slicer, work_dir=s.work_dir), version).run(once=args.once)
    return 0


if __name__ == "__main__":
    sys.exit(main())

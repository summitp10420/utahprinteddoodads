# Status

_Update this file at the end of every phase (and whenever a session stops mid-phase)._

| Phase | Status |
|---|---|
| Planning (PLAN.md, SCHEMA.md) | ✅ Approved by owner 2026-12-02 |
| 0. Slicer spike | 🟡 **In progress**: tooling written in a cloud session, **not yet run** on the desktop |
| 1. Intake filter + test corpus | ⬜ |
| 2. Supabase schema, migrations, RLS, storage | ⬜ |
| 3. Desktop worker | ⬜ |
| 4. Web UI | ⬜ |
| 5. Stripe checkout + Stripe Tax + email | ⬜ |
| 6. Admin queue | ⬜ |
| 7. Deferred items | ⬜ not scheduled |

## Current phase: 0 — Slicer spike

**Goal:** prove Bambu Studio 2.9.2.62's command-line slicer can slice an STL headlessly with the official X2D profiles and give us grams, print time and bounding box. Go/no-go for the whole architecture.

**Already done (cloud session, unverified on Windows):**
- `spike/make_test_models.py`: generates test STLs.
- `spike/profiles.py`: finds X2D machine/process/filament system profiles and flattens their `inherits` chains into standalone JSON.
- `spike/slice_spike.py`: runs a matrix of slice cases with timings, captures logs, parses results to `spike/out/results.json` and `results.md`.
- `spike/parse_outputs.py`: parses `Metadata/slice_info.config` and the G-code inside the exported 3MF (time, grams, per-feature filament split for support grams).
- `spike/tests/`: unit tests for the parsers and the profile flattener (pass in the cloud).

**Unknowns the spike must settle** (the tooling makes educated guesses for each):
- Exact X2D profile names and real build volume / dual-nozzle details.
- Whether the CLI accepts flattened system profiles via `--load-settings` / `--load-filaments`, or needs another form.
- Exact CLI flag names in 2.9.2.62 for arrange, orient and cloning copies. The runner saves `--help` output to `spike/out/cli_help.txt`, so read it and fix the flags.
- How to put support material on the second nozzle ("clean supports") for the X2D.
- Where model vs. support grams come from (G-code feature split is the fallback).

**Next step:**
1. Set up the desktop per `docs/DESKTOP_SETUP.md` (Python venv, `pip install -r spike/requirements.txt`).
2. `python -m pytest spike/tests -q`
3. `python spike/profiles.py --list`, then confirm the X2D profiles are found. Correct PLAN.md/SCHEMA.md build volumes if they differ.
4. `python spike/make_test_models.py`
5. `python spike/slice_spike.py`. Iterate on flags until the core case (20 mm cube, 0.20 Standard, PLA Basic) works, then the rest of the matrix.
6. Write `spike/FINDINGS.md` (working commands, profile names, timings, what failed, go/no-go). Update this file. Stop and report to the owner.

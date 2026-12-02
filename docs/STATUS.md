# Status

_Update this file at the end of every phase (and whenever a session stops mid-phase)._

| Phase | Status |
|---|---|
| Planning (PLAN.md, SCHEMA.md) | ✅ Approved by owner 2026-12-02 |
| 0. Slicer spike | ✅ Done 2026-12-01: **GO**, merged to `main`. See `spike/FINDINGS.md` |
| 1. Intake filter + test corpus | ✅ Done 2026-12-01, merged to `main`. See `worker/README.md` |
| 2. Supabase schema, migrations, RLS, storage | ✅ Done 2026-12-02: deployed to project `utahprinteddoodads` (`dbbpixuorkeilsnlrasx`). See `supabase/README.md` |
| 3. Desktop worker | 🟡 Built and tested offline with real slicing (branch `phase-3-worker`); **live run waits for the service key** |
| 4. Web UI | ⬜ |
| 5. Stripe checkout + Stripe Tax + email | ⬜ |
| 6. Admin queue | ⬜ |
| 7. Deferred items | ⬜ not scheduled |

Known bugs and deferred fixes: `docs/KNOWN_BUGS.md`.

## Last completed: Phase 1 — Intake filter + test corpus ✅

**Built:** `worker/intake/`, a pure Python library (no Supabase) that returns PASS / WARN / REJECT with machine codes, customer-facing messages, details and metrics, in the shape of `filter_results` / `filter_findings`. It covers every rule in PLAN.md §5. All thresholds are `FilterConfig` fields that map to `filter.*` config keys. Also: 3MF project reading (embedded settings, filaments used → in-stock mapping, custom G-code flag), unit-rescale handling via `scale=` / `units_confirmed=` (measured on an in-memory copy, geometry never modified), and a `python -m intake FILE` CLI.

**Tested:** `worker/tests/`: 24-file deterministic corpus (`make_corpus.py`, committed) with an exact expected outcome and codes per file, plus limits, rescale, metrics, 3MF and config tests. **48 tests pass** (68 including the spike tests). Also run on a real Bambu-exported 3MF and on 327k- and 1.3M-triangle meshes (3.7 s and 9 s for the whole filter).

**Choices the owner should know about:**
- **Inside-out (inverted) meshes are a WARN (`inconsistent_normals`), not a REJECT.** PLAN's code name says "zero_or_negative_volume", but DECISIONS #4 says reject only zero or invalid volume, and slicers print inverted meshes fine. Only truly zero-volume (flat or empty) models are rejected.
- **New WARN code `multi_color_not_supported`** for 3MFs that use more than one filament: they print in one color until KB-1 is fixed. (PLAN listed no rule for this.)
- While a units warning is open, the overhang, base-contact and thin-wall checks are skipped (they'd be measured at the wrong scale). The worker re-runs the filter after the customer answers.
- New deps: `embreex` (fast ray casting), `pymeshlab` (self-intersections), `rtree`, `networkx`, `lxml`, all installed in the venv only.

**Open issues:** KB-8 (thresholds untuned on real files), KB-9 (printability warnings are as-uploaded only), KB-10 (approximate checks on huge meshes). See `docs/KNOWN_BUGS.md`.

## Last completed: Phase 2 — Supabase schema, migrations, RLS, storage ✅

**Built:** four migrations (tables and enums; functions and triggers; RLS, grants and storage; advisor fixes), an idempotent seed, and an offline test suite. Differences from the schema draft are in SCHEMA.md §12.

**Deployed (2026-12-02):** the owner paused the FairPrice project to free a slot. Project **`utahprinteddoodads`** (ref `dbbpixuorkeilsnlrasx`, us-west-1, Free, org McBrier Tools) was created with the Supabase connector, then the migrations and seed were applied. Migration file names match the versions recorded in the project.

**Tested:**
- Offline: 24 tests on PGlite with a Supabase stand-in.
- On the real project: 24 isolation checks across two runs, using throwaway anonymous users, an admin and anon, all cleaned up afterwards. Both pass.
- Supabase security advisor: only the intentionally public functions and the no-policy `stripe_events` table remain.

**Owner to-dos (not blocking Phase 3):**
- Supabase dashboard → Authentication → allow **anonymous sign-ins** (needed in Phase 4).
- Copy the **service_role key** into `worker/.env` (template: `worker/.env.example`). Needed to run the Phase 3 worker against the real project.
- Decide on the 50 MB free-plan upload cap (KB-11).
- FairPrice stays paused until you restore it.

## Current phase: 3 — Desktop worker 🟡

**Built (branch `phase-3-worker`, 2026-12-02):** `worker/updworker/`. It claims tasks (`claim_worker_task`), runs the intake filter, creates the Economy spec and slice task, and slices with Bambu Studio using flattened profiles, the 0 g guard, and crash/timeout retries. It counts copies per plate, uploads the sliced 3MF, writes `slice_results.settings_used`, and sends a heartbeat every 15 s. Also: `python -m updworker check|run [--once]`, rotating logs, `run_worker.ps1` (auto-restart) and `install_task.ps1` (per-user scheduled task at logon, **not registered yet**), and `tests/e2e_supabase.py` for the live project. Details in `worker/README.md`.

**Tested:** 96 Python tests pass (intake + worker + spike). The worker tests slice for real with Bambu Studio: the Economy flow on a cube (3.7 g, 110 per plate), tree supports on the T (support grams split out), slice reuse when only quantity differs, 3MF and rescaled uploads, a deterministic slicer failure, a 0 g guard, crash retry, task retries and permanent failures. The Supabase HTTP layer is checked offline with a mock transport.

**Not yet tested:** a live run against the real project. It needs the service_role key in `worker/.env`. The file exists with the URL filled in; only the key line needs pasting.

**Found and fixed during the phase:** Bambu's arrange spaces copies by support type (a 20 mm cube: 110 / 49 / 20 per plate for none / normal / tree). Parts that need no support material are now counted with supports off (KB-14).

**New known issues:** KB-13 (3MF project settings not honored yet), KB-14, KB-15.

**To finish Phase 3 (owner, ~5 min):**
1. Paste the service_role key into `worker/.env` (Supabase → Project Settings → API keys).
2. Tell Claude, who then runs `python -m updworker check` and `python worker/tests/e2e_supabase.py` against the live project.
3. Optionally register the background task: `powershell -ExecutionPolicy Bypass -File worker\install_task.ps1`. Claude can do this too once you OK it.

## Next: Phase 4 — Web UI
Next.js on Vercel (Hobby): upload with a 3D preview, unit rescale offer, spec form, quote with line items and settings used, WARN acceptances, maintenance banner from `worker_online()`. Needs owner OK to link a Vercel account.

# Status

_Update this file at the end of every phase (and whenever a session stops mid-phase)._

| Phase | Status |
|---|---|
| Planning (PLAN.md, SCHEMA.md) | ✅ Approved by owner 2026-12-02 |
| 0. Slicer spike | ✅ **Done 2026-12-01: GO** (branch `phase-0-spike`, awaiting owner review). See `spike/FINDINGS.md` |
| 1. Intake filter + test corpus | ⬜ |
| 2. Supabase schema, migrations, RLS, storage | ⬜ |
| 3. Desktop worker | ⬜ |
| 4. Web UI | ⬜ |
| 5. Stripe checkout + Stripe Tax + email | ⬜ |
| 6. Admin queue | ⬜ |
| 7. Deferred items | ⬜ not scheduled |

## Current phase: 0 — Slicer spike ✅ done, awaiting owner review

**Result: GO.** Bambu Studio 2.9.2.62's CLI slices headlessly with flattened X2D system profiles in 1–3 s for small parts and about 76 s for a 1.3M-triangle mesh. Details, working command, profile names and timings are in `spike/FINDINGS.md`.

**What was done (desktop session, 2026-12-01):**
- Cloned the repo locally, set up `.venv` (Python 3.14.3), and ran the spike matrix: 16 cases plus extra experiments.
- Fixed the spike tooling to match reality: `draft_028` became `draft_024` (no 0.28 mm X2D process), template machine entries are filtered out, the CLI's `result.json` is the primary data source, 0 g counts as a failure, arrange-only gives the max-copies-per-plate count, and a 327k-triangle timing case was added. 20 unit tests pass.
- Corrected the approved docs with facts from the profiles: build height **261** (not 260) in PLAN.md and SCHEMA.md, and preset key `draft_028` → `draft_024` in SCHEMA.md.

**Open issues:**
- **Using a second filament crashes the CLI** (clean supports, multi-color). Both are deferred past the POC. Clean supports must not be offered until this is fixed. Next steps are listed in FINDINGS.md: a GUI-saved project test, a Bambu update, or OrcaSlicer (ask first).
- Pricing nuance: total print time includes about 5 min of per-plate start-up, which N × single-part pricing charges N times. Decide when building the quote.
- Check in Phase 3 that the worker's sliced 3MF opens and prints from Bambu Studio (`printer_model_id` is empty in it).

**Next step:** owner reviews Phase 0 and decides whether to merge `phase-0-spike` into `main` or open a PR. Then **Phase 1: intake filter + test corpus** (`worker/intake/`, per PLAN.md §5 and §9).

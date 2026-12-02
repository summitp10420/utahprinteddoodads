# Status

_Update this file at the end of every phase (and whenever a session stops mid-phase)._

| Phase | Status |
|---|---|
| Planning (PLAN.md, SCHEMA.md) | ✅ Approved by owner 2026-12-02 |
| 0. Slicer spike | ✅ Done 2026-12-01: **GO**, merged to `main`. See `spike/FINDINGS.md` |
| 1. Intake filter + test corpus | ✅ Done 2026-12-01, merged to `main`. See `worker/README.md` |
| 2. Supabase schema, migrations, RLS, storage | 🟡 **In progress**: migrations + tests done offline; **blocked on a Supabase project** (KB-11). Branch `phase-2-supabase` |
| 3. Desktop worker | ⬜ |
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

## Current phase: 2 — Supabase schema, migrations, RLS, storage 🟡

**Done (branch `phase-2-supabase`, 2026-12-01):**
- `supabase/migrations/`: all SCHEMA.md tables and enums; RLS on every table plus tightened table, column and function grants; the auth-user → customer trigger; versioned config; worker queue (`claim_worker_task`, `finish_worker_task`, `worker_online`); order state machine (`transition_order` + guard trigger + history); append-only audit log; storage buckets and policies. Differences from the draft are listed in SCHEMA.md §12.
- `supabase/seed.sql`: idempotent POC data (Phase 0 profile names, PLAN §4 config, placeholder terms).
- `supabase/tests/`: **24 tests pass** on PGlite (real Postgres 17 in WebAssembly, installed in the repo only) with a Supabase stand-in. They cover customer isolation, admin powers, service role, state machine, config versioning, worker queue, storage and seed idempotency.
- `supabase/config.jsonc` from the Supabase CLI (`npx supabase`, v3.5.0) with anonymous sign-ins on.
- Node.js 24.13 / npm 11.6 were already installed, so nothing system-wide was added.

**Blocked:** creating the Supabase project was refused because McBrier Tools already has 2 active free projects (FairPrice, bottom-detector). The free plan also caps uploads at 50 MB vs our 100 MB. See KB-11 for options. **Owner decision needed.**

**To finish Phase 2 once a project exists:** `npx supabase login` (owner), link, `db push`, seed, enable anonymous sign-ins, set the owner's admin role, and re-run the isolation checks against the real API (KB-12).

## After that: Phase 3 — Desktop worker
Poll and claim tasks, run the intake filter, slice with Bambu Studio (flattened profiles, 0 g guard), upload the sliced 3MF, heartbeat, retries, run as a Windows background service.

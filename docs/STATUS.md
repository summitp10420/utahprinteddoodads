# Status

_Update this file at the end of every phase (and whenever a session stops mid-phase)._

| Phase | Status |
|---|---|
| Planning (PLAN.md, SCHEMA.md) | ✅ Approved by owner 2026-12-02 |
| 0. Slicer spike | ✅ Done 2026-12-01: **GO**, merged to `main`. See `spike/FINDINGS.md` |
| 1. Intake filter + test corpus | ✅ Done 2026-12-01, merged to `main`. See `worker/README.md` |
| 2. Supabase schema, migrations, RLS, storage | ✅ Done 2026-12-02: deployed to project `utahprinteddoodads` (`dbbpixuorkeilsnlrasx`). See `supabase/README.md` |
| 3. Desktop worker | ✅ Done 2026-12-02: live on the desktop as a scheduled task; end-to-end tested against the real project |
| 4. Web UI | ✅ Done 2026-12-02 (local), merged to `main`; real anonymous visitor flow verified |
| 5. Stripe checkout + Stripe Tax + email | ✅ Done 2026-12-03, live on Vercel, merged to `main` |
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

## Last completed: Phase 3 — Desktop worker ✅

**Built:** `worker/updworker/`: claim → filter → Economy spec → slice with Bambu Studio → copies per plate → sliced 3MF to storage → `slice_results`, plus a heartbeat every 15 s, retries, logs, `check` / `run` CLI, `run_worker.ps1` and `install_task.ps1`. Details in `worker/README.md`.

**Tested:**
- 96 Python tests pass offline, including real Bambu slices.
- **Live (2026-12-02):** the owner put the secret key in `worker/.env`. `python -m updworker check` OK. `tests/e2e_supabase.py` passed 7/7 twice: once with an in-process worker, and once with `--external` against the **background worker** (filter 1.4 s + slice 10.3 s; 3.72 g, 760 s, 110 per plate). The test data was deleted afterwards, which was confirmed (0 users, rows and storage objects).

**Running now:** scheduled task `UtahPrintedDoodadsWorker` (per user, starts at logon, restarts on exit), registered with the owner's OK. Logs: `worker\work\logs\worker.log`. Remove it with `worker\install_task.ps1 -Uninstall`.

**Owner to-do:** set Windows to never sleep while plugged in (Settings → System → Power), or the site shows "down for maintenance" when the PC sleeps.

**Open issues:** KB-13 (3MF project settings), KB-14 (copies per plate with supports), KB-15 (failed filter leaves the upload in `filtering`), plus the earlier slicer/pricing items in `docs/KNOWN_BUGS.md`.

## Last completed: Phase 4 — Web UI ✅ (local)

**Built (branch `phase-4-web`):** `web/`, a Next.js 16 app.
- Pages: home with drag-and-drop upload, instant three.js preview and dimensions; quote page with live status, units question, warnings to accept, settings form (material, layer height, infill, walls, supports, orientation, quantity capped by copies per plate), debounced re-slice, and the quote with line items and settings used.
- Server routes: upload start (signed URL straight to Storage, rate limit), upload complete, units answer, specs, accept warnings, quote. Pricing follows PLAN.md §4 in integer cents with a frozen `rates_snapshot`.
- Maintenance banner from `worker_online()`. Details in `web/README.md`; owner instructions in `docs/OPERATIONS.md` §5.

**Tested:**
- `npm test`: 8 unit tests (the PLAN.md worked example prices to the cent; the spec hash matches the Python worker's golden value).
- `npm run e2e`: **24/24 against the live stack** (dev server + Supabase + background worker): cube → Economy quote; settings change → re-slice → ×5 quote; identical spec reused; invalid and over-cap specs refused; inch cube → units question → rescale → 25.4 mm; overhang warning accepted with time and browser recorded; oversize rejected and unquotable; customer B can't read or modify customer A's upload, spec or quote; wrong file type and missing session refused. Test data deleted and confirmed.
- In the browser: the preview renders, the quote page renders, tree supports re-priced (6.9 → 4.8 g), the quantity cap follows the current settings (bug found and fixed), ×3 re-priced instantly, and the warning checkbox works.
- Production build passes; the secret key is confirmed absent from browser bundles; lint and types clean.

**Real visitor verified (2026-12-02):** after the owner enabled anonymous sign-ins, a fresh browser visitor uploaded a file and got a quote ($5.18 at the new $5 minimum). Raising infill to 100% found and fixed KB-19.

**New known issues:** KB-16 (small parts all hit the $10 minimum: pricing decision), KB-17 (quote tied to one browser until Phase 5), KB-18 (polling).

## Last completed: Phase 5 — Checkout + email ✅ (live)

**Built:** checkout route (quote, terms and warning checks; order; Stripe customer at the pickup address; Stripe Checkout with Stripe Tax and a no-tax fallback), signature-verified idempotent webhook, order page by signed link (also confirms payment on return), terms page, Gmail order emails (customer + admin). The site is deployed at **https://utahprinteddoodads.vercel.app** (Vercel Hobby, team McBrier Tools, auto-deploy from `main`).

**Tested:**
- Owner test orders **UPD-1001…1004** on production with Stripe test card: paid → in review, history and audit, quote converted, `warn_accepted` flag, Stripe Tax ran ($0, no Utah registration).
- Webhook 400 (secret mismatch) fixed by the owner; a resent event was processed without double-counting.
- Emails: a Gmail test from the desktop, then UPD-1004 delivered both the customer confirmation and the admin alert after KB-22 was fixed.
- Final run: web 15 unit, database 24, Python 97, and live web e2e 24/24.

**Fixed along the way:** KB-19 (100% infill), KB-20 (worker stop/restart), KB-21 (`/terms` build), KB-22 (live email + order page).

**Open:** KB-23 (no automated checkout test), KB-24 (no Utah tax registration), KB-16 (pricing still mostly handling fee), KB-17/18, plus the earlier slicer items (KB-1 second filament, KB-2 per-plate start-up time, KB-13 3MF settings).

## Next: Phase 6 — Admin queue
Owner-only admin pages on the same site (Supabase login with `app_metadata.role = admin`):
- **Order queue:** paid / in review / on hold, with file, settings, accepted warnings, customer, and a download of the sliced 3MF.
- **Actions** through `transition_order`: approve, refuse (with reason and a **Stripe refund**), on hold, printing, printed / failed print (reprint = new attempt), ready for pickup (emails the customer the pickup details), completed. Admin notes, and print attempts / failures (`print_jobs`).
- **Rates/config editor** (versioned, with a quote preview), **material stock toggles**, the pickup address, and a failed worker tasks list with retry (KB-15).
- An automated checkout test (KB-23).

**Needs from the owner:** the email you want to log in to the admin pages with. Claude creates the login and sets your admin role.

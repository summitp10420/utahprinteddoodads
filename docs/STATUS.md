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
| 6. Admin queue | ✅ Done 2026-12-03, live, merged to `main` |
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

## Last completed: Phase 6 — Admin queue ✅ (live)

**Built:** `/admin` on the live site.
- Sign-in by emailed one-time link (admin role only; the owner's account was created).
- Order queue with tabs, and an order page showing part, settings, downloads (sliced 3MF / original), accepted warnings, customer, payment (link to Stripe), print attempts, history and notes.
- Actions through the state machine: approve, hold / release, refuse + full Stripe refund + email, start print, printed (actual grams), failed (cause + reason), reprint, ready for pickup + email, completed, retry refund.
- Settings: versioned price/limit editor with ranges and a live price preview, materials stock and cost, pickup address.
- Worker page: heartbeat, failed tasks with retry, stuck uploads.
- Emails never go to reserved test domains.

**Tested:**
- `npm run e2e:orders`: **37/37**. Checkout validation; real test-mode Stripe session; webhook signature rejection, signed payment and duplicate ignored; customers and anonymous refused by admin routes; the full admin flow with a failed print and reprint (2 attempts, 8 admin history entries with the admin's id); sliced 3MF download; refuse + **real Stripe test refund**; settings range check, versioned save and restore.
- Sign-in link redeemed once and rejected on reuse; the login reply is the same for admins and others.
- Admin pages checked in the browser against the owner's 4 test orders.
- Regressions: web 16 unit, database 24, Python 97, live web e2e 24/24.

**Open:** KB-25 (sign-in depends on Gmail), KB-26 (pickup address only in the email), KB-24 (Utah tax registration), KB-16 (pricing), and the slicer items KB-1/2/13.

## Added after Phase 6 — Materials catalog ✅ (2026-12-03)

**Built:** admin **Materials** page (add from the worker-reported Bambu profiles with a test slice before customers see it; in/out of stock; retire/restore; cost per gram with Bambu's list price as a hint; flags pre-filled by type; Economy badge). Economy quotes use the cheapest offered material. A build plate setting fixes PETG/ABS slicing (KB-27). Database additions approved by the owner (SCHEMA.md §13).

**Tested:** database 27/27 (new: customer visibility rules, admin-only profile list, verify-task constraint); Python 104 (new: verify success/failure with real Bambu, cheapest Economy, profile publishing, a guard that both repos implement every method, live request shapes); `npm run e2e:orders` 50/50 against the live stack, including a PETG color verified by the background worker, hidden by out of stock and by retire, duplicate and unknown profiles refused, customers refused; materials page checked in the browser.

**Owner to-do:** set **Prices & settings → Build plate** to the plate you actually print on.

## Added 2026-12-26 — Stocked catalog + Economy material setting

**Catalog (database only):** the X2D has arrived. The Dec 22 Bambu order was added from the owner's email: 13 new materials (PLA Basic Yellow/Mistletoe Green/Red/Pumpkin Orange, PLA Translucent Cherry Pink, PLA Silk+ Blue/Silver/Candy Red, PLA Silk Multi-Color Mystic Magenta, PLA Glow Glow Yellow, PETG Basic Reflex Blue/Black, PETG Matte White), 15 offered in all. Costs from regular store prices; no test slices, by the owner's choice (DECISIONS #36). Black/White PLA Basic corrected from the 2.0¢/g placeholder to 1.799¢/g.

**Economy material setting (branch `phase-6c-economy-material`):** Prices & settings → **Economy material** (`economy_material_id`, DECISIONS #35). Worker (`specs.economy_material()`), Settings price preview and the Materials badge all use the same rule: the chosen material while offered, else the cheapest. The API accepts only offered materials or "" (automatic).

**Tested:** worker 80 pass (3 new: choice, fallback, pure helper); `test_publish_filament_profiles` and Bambu slicing tests need Bambu Studio and were not run in the cloud session. Web unit 20 pass (4 new), lint, typecheck and production build clean. Not yet run: live e2e, and the setting in the browser.

**To go live:** merge to `main` (Vercel deploys the website), then on the desktop pull and restart the worker (OPERATIONS.md §4.1), then pick the material in Prices & settings.

## Next (parked until the printer arrives, DECISIONS #34)
**When the X2D arrives:** print the worker's sliced 3MF for an order (KB-3); compare real grams and time with the slice and measure power draw (plug meter) to calibrate the price inputs; run real orders through the admin flow; then revisit pricing (KB-16 labor/setup, KB-2 per-plate start-up) and Phase 7 (shipping, second printer, multi-color, instant estimates, printer control).

**Meanwhile (optional, no printer needed):** tune the file checks with real models (KB-8, OPERATIONS.md §4.6); email-driven inventory updates in a separate **Claude Duet** session: draft prompt in `docs/prompts/inventory-email-agent.md` (Bambu store emails → proposals the owner approves in an admin inbox; a narrow submit-only key).

**Before real sales:** real pickup address, Utah sales tax license + Stripe Tax registration, reviewed terms, real prices, Vercel Pro + Supabase Pro, live Stripe keys (lift the test-key guard).

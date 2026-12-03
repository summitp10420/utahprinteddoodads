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
| 5. Stripe checkout + Stripe Tax + email | 🟡 Code written; site live on Vercel; **waiting on Stripe test key + Gmail app password** |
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

## Current phase: 5 — Checkout + email 🟡

**Done so far (branch `phase-5-checkout`):**
- `POST /api/checkout`: checks the quote is active, unexpired and owned by the visitor, that every warning was accepted and that the current terms were accepted. It saves the email, creates the order (`awaiting_payment`, pickup, terms version and time, `needs_review_reason`), creates or updates the Stripe customer with the pickup address (Stripe Tax at the shop, DECISIONS #5), and opens a Stripe Checkout session (test keys only; tax code general goods). If Stripe Tax isn't set up, it falls back to no tax and flags the order `tax_not_calculated`.
- `POST /api/stripe/webhook`: signature-verified, idempotent (`stripe_events`); paid → `transition_order` paid → in_review; expired → expired.
- Order page `/orders/[id]?t=…`: a signed link (no login) that also confirms the payment with Stripe on return, so local testing works without webhooks. Terms page `/terms`. Checkout form on the quote page.
- Emails via Gmail SMTP: customer confirmation and an admin "new paid order" alert, with the order link.
- 15 web unit tests (signed links, live-key refusal, email skip, pricing, spec hash).
- Owner settings applied: **$5 minimum** (DECISIONS #24), **test pickup address** (#25).
- Fixed: 100% infill (KB-19); worker stop/restart (KB-20, new `stop_worker.ps1` / `restart_worker.ps1`).

**Change from the plan, for the owner to confirm:** emails carry a **signed private order link** instead of a Supabase magic link (DECISIONS #15). Supabase's built-in email sends only about 2 messages an hour, and the link works the same for the customer.

**Waiting on the owner (see OPERATIONS.md §4.8):**
1. `STRIPE_SECRET_KEY` (sk_test_…) in `web\.env.local`.
2. Gmail app password + `SMTP_USER` / `EMAIL_FROM` / `ADMIN_EMAIL` in `web\.env.local`.
3. ~~Vercel login~~ **Done 2026-12-02:** deployed to **https://utahprinteddoodads.vercel.app**; root `.vercelignore` uploads only `web/`; env vars set as sensitive; GitHub auto-deploy on push to `main`; **web e2e 24/24 against production**. Stripe and SMTP env vars get added on Vercel once filled in locally.
4. Optional: Stripe Tax → Registrations → Utah (test mode).

**Verified live (2026-12-03):** owner order **UPD-1001** on https://utahprinteddoodads.vercel.app: upload → warning accepted → terms → Stripe Checkout (test card) → **$10.37 paid**, Stripe Tax ran at 84103 ($0: no Utah registration yet) → order `in_review`, quote converted, history and audit written, flagged `warn_accepted`. The webhook first returned 400 (the Vercel signing secret didn't match the endpoint); the owner fixed it, and a Stripe **Resend → 200** was processed without double-counting (still 1 order, 1 payment, 3 history rows).

**Still to do:** Gmail settings in Vercel (then a test order should send both emails), optionally the Utah registration in Stripe Tax, the Stripe test key in `web\.env.local` for a local automated checkout test, then the phase wrap-up and merge.

## Next: Phase 5 — Checkout + email
Stripe Checkout (test mode) with Stripe Tax, webhook → payment + order status (`transition_order`), terms acceptance (stored with version and time), email capture with a magic link to the order, confirmation emails via Gmail SMTP. **Needs the owner:** a Stripe account in test mode (with Stripe Tax and the Utah registration in test mode), a Gmail app password, and the shop pickup address for tax. Deploying to Vercel (Hobby) can happen here or later, with the owner's OK.

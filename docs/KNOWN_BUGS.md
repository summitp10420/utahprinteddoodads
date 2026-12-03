# Known bugs and open issues

Things we know are wrong or unverified and have chosen to work around for now so we keep moving toward the MVP. Add new entries at the bottom with the next ID. When one is fixed, set **Status** to Fixed with the date and commit, and keep the entry.

**Severity:** 🔴 blocks a POC feature · 🟠 wrong numbers or risk to customers or the printer · 🟡 minor / cosmetic / diagnostics

**Test tomorrow?** marks items with a cheap test, and whether the owner has to do it (needs the Bambu Studio GUI or the printer).

## Summary

| ID | Sev | Area | Title | Status | Test tomorrow? |
|---|---|---|---|---|---|
| KB-1 | 🔴 | slicer | CLI crashes when a second filament is used (clean supports, multi-color) | Open: features hidden | Yes, owner (GUI, 5 min) |
| KB-2 | 🟠 | pricing | Per-plate start-up time (~5 min) is charged N times for N copies | Open: decide in Phase 3/5 | No: needs a decision |
| KB-3 | 🟠 | slicer / ops | Worker's sliced 3MF has an empty `printer_model_id`; printability from Bambu Studio unverified | Open | Yes, owner (GUI + printer) |
| KB-4 | 🟠 | slicer | Unflattened profiles slice "successfully" with 0 g | Mitigated in spike; worker must guard | No |
| KB-5 | 🟡 | slicer | `--clone-objects` likely can't be combined with a 3MF input | Open: untested | Yes, Claude |
| KB-6 | 🟡 | slicer | `bambu-studio.exe --help` prints nothing; app logs are encrypted | Won't fix (Bambu) | No |
| KB-7 | 🟡 | slicer | Slice wall-clock time varies 2–5× run to run on the desktop | Open | Yes, Claude |
| KB-8 | 🟠 | intake | Filter thresholds not yet tuned on real-world files | Open | Yes, owner (drop in files) |
| KB-9 | 🟡 | intake | Overhang / base-contact warnings use the as-uploaded orientation only | Open: revisit in Phase 3 | No |
| KB-10 | 🟡 | intake | Thin-wall check is a sampled approximation; self-intersection check skipped above 1M triangles | Accepted for POC | No |
| KB-11 | 🟠 | infra | Free plan caps uploads at 50 MB (we promise 100 MB); project slot freed by pausing FairPrice | Partly fixed 2026-12-02; upload cap open | No: needs a decision |
| KB-12 | 🟡 | database | RLS tests run on PGlite with a Supabase stand-in | Fixed 2026-12-02: key checks re-run on the real project | No |
| KB-13 | 🟠 | worker | Uploaded 3MF print settings are not honored yet (mesh only, sliced with the chosen specs) | Open: post-MVP | No |
| KB-14 | 🟡 | worker | Copies per plate are conservative for parts that need supports | Accepted | No |
| KB-15 | 🟡 | worker | A filter task that fails all retries leaves the upload in `filtering` | Mitigated 2026-12-03: admin Worker page lists it with Retry | No |
| KB-16 | 🟠 | pricing | Most small parts price at exactly the $10 order minimum, so different settings show the same total | Open: owner decision | No |
| KB-17 | 🟡 | web | A quote only opens in the browser that created it (anonymous session) | Open: Phase 5 email link | No |
| KB-18 | 🟡 | web | Quote page polls every 3 s while open; no live push | Accepted for POC | No |
| KB-19 | 🟠 | worker | 100% infill failed to slice (Bambu exit −18) | Fixed 2026-12-02 | No |
| KB-20 | 🟠 | ops | `Stop-ScheduledTask` left the worker running old code | Fixed 2026-12-02 | No |
| KB-21 | 🟡 | web | `/terms` broke the production build (date read during prerender) | Fixed 2026-12-02 | No |
| KB-22 | 🟠 | web | Live order emails failed (placeholder SMTP_USER on Vercel; mailer tried to log in with it); order page prerender error | Fixed 2026-12-03 | No |
| KB-23 | 🟡 | web | No automated checkout test; checkout verified by hand (4 live test orders) | Fixed 2026-12-03: `npm run e2e:orders` | No |
| KB-24 | 🟡 | tax | Stripe Tax shows $0: Utah not registered in Stripe (test mode) | Open: owner, optional | No |
| KB-25 | 🟡 | admin | Admin sign-in depends on Gmail sending the link | Accepted | No |
| KB-26 | 🟡 | web | Customer order page doesn't show the pickup address (it's in the "ready" email) | Open: polish | No |
| KB-27 | 🟠 | worker | Slices used Bambu's default Cool Plate, which refuses PETG/ABS (exit −61) | Fixed 2026-12-03: `printer.bed_type` setting | Yes, owner (confirm your plate) |
| KB-28 | 🟡 | database | New tables are granted to anon/authenticated by Supabase default | Handled per table; checklist item | No |

---

### KB-1 · CLI crashes when a second filament is used
- **Severity:** 🔴 (blocks clean supports and multi-color, both deferred past the POC)
- **Found:** 2026-12-01, Phase 0. Details in `spike/FINDINGS.md` → "Open problem".
- **Symptom:** `bambu-studio.exe` exits `0xC0000005` (access violation in `BambuStudio.dll`) and writes no `result.json` whenever filament 2 is actually used: supports on filament 2, or an object assigned to filament 2. Loading two filaments is fine as long as only filament 1 is used. Same crash on the H2D profile; the A1 returns −100.
- **Already tried:** `--filament-map`, `--filament-map-mode Manual`, sized `filament_nozzle_map`/`filament_map_2`/`filament_volume_map`, sized flush arrays, a support filament profile as filament 2, `--load-filament-ids`, and slicing an edited 3MF project.
- **Workaround:** the quote form doesn't offer clean supports or multi-color. `spec_selections.clean_supports` stays false. Uploaded multi-color 3MFs are flagged by the intake filter and print in one color (see Phase 1).
- **Next test (owner, ~5 min):** in the Bambu Studio GUI, load `spike/out/models/overhang_t.stl` on the X2D, add a second PLA Basic filament, turn on tree supports with support and interface filament = 2, then **save the project without slicing** as `spike/out/gui_clean_supports.3mf`. Claude then runs the CLI on it. If the GUI-made project slices, we build projects the way the GUI does. Otherwise: retry after the next Bambu Studio update, or try OrcaSlicer (ask before installing).

### KB-2 · Per-plate start-up time is charged N times
- **Severity:** 🟠 (overcharge, small)
- **Found:** 2026-12-01, Phase 0.
- **Detail:** the slicer's `total_predication` includes about 287 s of start G-code (heating, calibration) per plate. PLAN prices quantity as N × single-part price, so N copies pay that start-up N times. Example: 10 copies pay about 47 min of machine time that is spent once (≈ $0.57 at the $0.73/hr estimate).
- **Proposed fix:** price per part from `main_predication` (model-only time) plus a one-time "plate setup" time, or accept it as a small margin. **Owner decision** when building the quote (Phase 3/5).

### KB-3 · Sliced 3MF printability unverified
- **Severity:** 🟠 (operator workflow risk)
- **Found:** 2026-12-01, Phase 0.
- **Detail:** `Metadata/slice_info.config` in the CLI-exported 3MF has `printer_model_id=""`. Bambu Studio or the printer might refuse it, or re-slice it.
- **Next test (owner, needs the printer):** open `spike/out/runs/cube_std/result.3mf` in Bambu Studio, check that it shows as an X2D plate, and print it (a 20 mm cube, about 14 min). Fallback: the operator re-slices in the GUI with the settings recorded in `slice_results.settings_used`.

### KB-4 · Unflattened profiles report 0 g
- **Severity:** 🟠 (a free quote if unguarded)
- **Found:** 2026-12-01, Phase 0.
- **Detail:** passing raw system profile files (with `inherits`) to the CLI returns "Success." with 0 g, because filament density isn't resolved.
- **Mitigation:** always pass flattened profiles (`spike/profiles.py`). The spike runner treats 0 g as a failure. **The Phase 3 worker must do the same** (0 g or 0 s → `slicer_failed`).

### KB-5 · `--clone-objects` with a 3MF input
- **Severity:** 🟡
- **Found:** 2026-12-01, Phase 0 (from an error string in the DLL: "can not load 3mf when set loaded_filament_ids or clone_objects").
- **Impact:** max-copies-per-plate for uploaded 3MF projects may need a different method (for example, export the meshes to STL and arrange those).
- **Next test (Claude):** run arrange-only with `--clone-objects 50` on a 3MF.

### KB-6 · CLI has no help output; logs encrypted
- **Severity:** 🟡 (diagnostics only)
- **Detail:** `--help` writes nothing even with redirected handles. `%APPDATA%\BambuStudio\log` files are encrypted. Option names came from strings in `BambuStudio.dll`. Crashes are visible in the Windows Application event log (Event ID 1000).
- **Status:** won't fix (Bambu's behavior). Diagnose with `result.json`, exit codes and the event log.

### KB-7 · Slice time varies a lot between runs
- **Severity:** 🟡 (affects the "Recalculating…" estimate and worker throughput)
- **Detail:** the same 327k-triangle slice took 26–37 s across runs (11 s by the slicer's own internal timers), and small parts took 1–9 s. The desktop is a 4-core laptop-class CPU (i7-1165G7) doing other work.
- **Next test (Claude):** time 10 runs while idle vs. busy. Consider running the worker's slicer process at a higher priority, or warn customers that big files take up to about 2 min.

### KB-8 · Filter thresholds not tuned on real files
- **Severity:** 🟠 (false WARNs annoy customers; false PASSes cost failed prints)
- **Found:** 2026-12-01, Phase 1.
- **Detail:** every threshold (0.8 mm walls with 2% of the surface allowed, 200 mm² overhang, 25 mm² base contact, height/√base > 8, 10 mm / 1000 mm unit guesses) is a starting estimate checked only against the generated corpus.
- **Next test (owner, ~15 min):** put 10–20 real STL/3MF files you'd expect customers to send (your own designs, popular downloads, a few known-bad ones) in `worker/tests/realworld/` (it's gitignored, so nothing gets committed), and tell Claude which ones should pass, warn or reject. Claude runs the filter, compares, and tunes the `filter.*` defaults.

### KB-9 · Printability warnings are as-uploaded only
- **Severity:** 🟡
- **Detail:** `large_overhang_area` and `small_base_contact` measure the model the way it sits in the file. If the customer picks auto-orient, the slicer may fix both (the overhang T lies flat with no supports), so the warning can be noise.
- **Plan:** in Phase 3, once the slicer has oriented the model, re-measure on the oriented mesh or drop these two warnings when orientation = auto.

### KB-10 · Approximate checks on big meshes
- **Severity:** 🟡
- **Detail:** thin walls are measured by casting 4,000 rays inward from random surface points, so very small thin features can be missed and sharp internal corners can add a few false samples. Without the `embreex` package it's skipped above 50k triangles. The self-intersection check (pymeshlab) is skipped above 1M triangles (time); `metrics.self_intersection_skipped` records it. Timing on this desktop: 327k triangles ≈ 3.7 s, 1.3M ≈ 9 s for the whole filter.

### KB-11 · Supabase project slot; free-plan upload cap
- **Status (2026-12-02):** owner paused FairPrice; project `utahprinteddoodads` (`dbbpixuorkeilsnlrasx`) created and deployed. **Still open:** the 50 MB free-plan upload cap vs the 100 MB promise. FairPrice stays paused until restored from the dashboard.
- **Severity:** 🟠 (was 🔴 while it blocked Phase 2)
- **Found:** 2026-12-01, Phase 2.
- **Detail:** creating `utahprinteddoodads` in the McBrier Tools organization was refused: it already has 2 active free projects (FairPrice, bottom-detector), and the free plan allows 2. Separately, the free plan limits uploads to **50 MB per file**, but DECISIONS #18 promises 100 MB.
- **Options:** (a) pause one of the two active free projects, which takes that app offline until it's restored; (b) upgrade McBrier Tools to Pro (~$25/month), which also lifts the upload cap. Pro was already planned before real sales. (c) Use a second free organization, if Supabase allows it for this account. On the free plan, `filter.max_file_mb` should drop to 50 until Pro.
- **Meanwhile:** migrations are written and tested offline (KB-12), ready for `supabase db push`.

### KB-12 · Database tests use a stand-in for Supabase
- **Status:** fixed 2026-12-02. 14 + 10 isolation checks passed on the real project (see supabase/README.md). The PGlite suite stays as the fast offline check. Storage-object policies were only verified offline, because direct writes to `storage.objects` aren't allowed on Supabase; Phase 4's real uploads will exercise them.
- **Severity:** 🟡
- **Detail:** `supabase/tests` runs the real migrations on PGlite (Postgres 17) with a hand-written stand-in for Supabase's roles, `auth` schema, `storage` schema and default grants. Real Supabase differs in details: storage policies, how PostgREST sets claims, extension schemas, and whether migrations may create policies on `storage.objects`.
- **Next test (Claude, once the project exists):** `supabase db push`, seed, then repeat the key isolation checks through the real API with two anonymous users plus the admin.

### KB-13 · 3MF print settings not honored yet
- **Severity:** 🟠 (differs from DECISIONS #3)
- **Found:** 2026-12-02, Phase 3.
- **Detail:** the worker turns an uploaded 3MF into a plain mesh (STL working copy) and slices it with the customer's specs or Economy. The project's own layer height, infill, per-object settings, modifiers and painted supports are ignored, and so is custom G-code. That's the safe direction: our machine profile, no foreign G-code.
- **Why deferred:** honoring project settings means slicing the 3MF with our machine profile forced in, filaments remapped and G-code stripped, which needs its own spike. The `--clone-objects`-with-3MF limitation (KB-5) also applies.
- **Plan:** post-MVP. Until then the web UI should say "3MF files are quoted with the settings you choose here".

### KB-14 · Copies per plate are conservative when supports are needed
- **Severity:** 🟡
- **Detail:** Bambu's arrange leaves extra room for supports (a 20 mm cube: 110 per plate without supports, 49 with normal, 20 with tree). The worker counts copies with supports off when the part needed no support material, so the cube gets 110. Parts that really need supports keep Bambu's wider spacing, which caps the quantity lower than strictly necessary.

### KB-15 · Filter system failure leaves the upload in `filtering`
- **Severity:** 🟡
- **Detail:** if a `filter` task fails all 3 attempts for a system reason (download error, crash), the task is `failed` but the upload stays `filtering`. A customer would see "still checking your file".
- **Plan:** Phase 4 shows a timeout message after a few minutes; Phase 6's admin queue lists failed tasks for a manual retry.

### KB-16 · Small parts all land on the $10 minimum
- **Severity:** 🟠 (business, not code)
- **Found:** 2026-12-02, Phase 4 testing.
- **Detail:** with PLAN.md §4 rates, a typical small part costs well under a dollar in material and machine time. The $5 handling fee plus the $10 order minimum mean almost every small quote is exactly **$10.00**, whatever the settings. In testing, Economy, Fine 40% infill, tree supports and ×3 copies all showed $10.00. The customer sees settings change nothing, and the price carries no information. PLAN.md §4 already warned that cost + 20% doesn't pay for your time.
- **Options (owner decision):** a lower minimum with a higher handling fee, a per-part setup fee, a real labour rate, or showing "includes $X minimum" more prominently. All are config changes (§4.3 in OPERATIONS.md), no code.

### KB-17 · Quotes are tied to one browser
- **Severity:** 🟡
- **Detail:** visitors are anonymous Supabase users stored in the browser. Another browser, a private window or cleared site data can't open the quote ("Quote not found").
- **Plan:** Phase 5 asks for an email at checkout and sends a magic link that opens the order anywhere.

### KB-18 · Polling instead of live updates
- **Severity:** 🟡
- **Detail:** the quote page re-reads its rows every 3 s while open (a few cheap queries). Fine at POC traffic. Supabase Realtime could replace it later.

### KB-19 · 100% infill wouldn't slice (fixed)
- **Found:** 2026-12-02, Phase 5 browser testing (infill slider to 100%).
- **Cause:** Bambu Studio 2.9.2.62 rejects 100% sparse infill with its default `grid` pattern (also `rectilinear` and `crosshatch`): exit −18 "Invalid parameter value(s)". 95% and 99% work.
- **Fix:** at 100% the worker sets `sparse_infill_pattern = zig-zag`, the pattern Bambu accepts (`worker/updworker/specs.py`, tests added).

### KB-20 · Stopping the task didn't stop the worker (fixed)
- **Found:** 2026-12-02, restarting the worker to load the KB-19 fix.
- **Cause:** `Stop-ScheduledTask` ends the PowerShell wrapper (`run_worker.ps1`) but not its Python child, so the old worker kept running old code.
- **Fix:** `worker/stop_worker.ps1` and `worker/restart_worker.ps1` stop the Python process too, and `run_worker.ps1` ends any leftover worker when it starts, so there's never more than one. The manual now uses these scripts.

### KB-21 · `/terms` failed the production build (fixed)
- **Found:** 2026-12-02, first Vercel deploy. The page read the current date while Next.js prerendered it, which Next 16 refuses with cache components.
- **Fix:** the page calls `connection()` so it renders per request. **Lesson:** run `npm run build` before every deploy (now in §5 of the manual).

### KB-22 · Live order emails failed (fixed)
- **Found:** 2026-12-03, owner test orders UPD-1002/1003 (orders paid fine; no emails).
- **Cause:** `SMTP_USER` and `EMAIL_FROM` on Vercel were still `replace-me`. The mailer only treated a placeholder *password* as "not configured", so it tried to log in to Gmail as "replace-me" (535 bad credentials). The order page also logged a "Date.now() while prerendering" error.
- **Fix:** values synced from the working local file; the mailer uses the same `emailConfigured()` check as the order page; the order page calls `connection()`. UPD-1004 sent both emails.

### KB-23 · Checkout has no automated test
- **Detail:** `npm run e2e` covers upload → quote but stops before payment, because completing Stripe's hosted checkout needs a browser. Checkout, webhook, emails and idempotency were verified by hand with 4 live test orders and a webhook resend.
- **Plan:** in Phase 6, add a test that creates a Checkout Session and completes it with Stripe's test helpers, plus a signed fake webhook, so payment handling is checked on every run.

### KB-24 · Sales tax shows $0
- **Detail:** Stripe Tax is on and runs at the pickup address, but collects nothing until a Utah registration is added (Stripe → Tax → Registrations, test mode). A Utah sales tax license is needed before live sales (PLAN.md §6).

### KB-25 · Admin sign-in depends on Gmail
- **Detail:** admin sign-in links go out through the site's Gmail (Supabase's own email is rate-limited). If the Gmail settings break, the owner can't sign in to `/admin`.
- **Workaround:** Claude can generate a one-time link directly (Supabase admin API) or fix the SMTP settings (OPERATIONS.md §4.8). Long term: a second admin sign-in method (passkey or password).

### KB-26 · Pickup address only in the email
- **Detail:** when an order is ready, the customer gets the address by email; the order page only says "Ready for pickup". Small polish item.

### KB-27 · Build plate wasn't specified (fixed; owner to confirm the plate)
- **Found:** 2026-12-03, verifying the first PETG material: "Filaments are not compatible with the plate type" (exit −61).
- **Cause:** the Bambu CLI defaults to the **Cool Plate**, where Bambu's PETG and ABS profiles have bed temperature 0 (not allowed). PLA works on every plate, which is why it never showed up.
- **Fix:** config `printer.bed_type` (default **Textured PEI Plate**) is passed as `--curr-bed-type` on every slice, test slice and copies-per-plate run, and is recorded in `settings_used`. Admin → Prices & settings has a dropdown limited to the five names tested with the CLI (Textured PEI, High Temp, Engineering, Cool, Supertack); other names crash the slicer. PLA grams and time are identical across plates, so earlier quotes are unaffected.
- **Owner:** set it to the plate you actually print on.

### KB-28 · New tables get default grants
- **Detail:** Supabase grants every new `public` table to `anon` and `authenticated`. RLS still blocks rows without a policy, but the Phase 2 "grant only what's needed" layer has to be repeated per table. Every migration that creates a table must `revoke all … from anon, authenticated` and grant back only what's used (done for `filament_profiles_available`; the database tests check it).


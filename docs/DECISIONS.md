# Decision log

Decisions the owner has made. Newest at the bottom. Don't re-ask these; propose a change if something new makes one wrong.

| # | Date | Decision | Why / notes |
|---|---|---|---|
| 1 | 2026-12-02 | **Proof of concept** on free tiers (Vercel Hobby, Supabase Free, Stripe test mode). Move to Vercel Pro / Supabase Pro only if the POC succeeds and before real sales. | Owner is learning and building; no launch date. Vercel Hobby forbids commercial use and Supabase Free pauses inactive projects, so neither is acceptable for launch. |
| 2 | 2026-12-02 | **Worker offline → show "Our print server is down for maintenance. Please come back later."** and block uploads. Detected with a `worker_heartbeats` row older than 60 s. | POC simplicity. Queue-and-email is post-POC. |
| 3 | 2026-12-02 | **Uploaded 3MF:** honor its print settings, but always force our machine profile, strip custom G-code and map filaments to in-stock materials (unmappable → WARN/REJECT). | Protects the printer from arbitrary G-code and foreign profiles. |
| 4 | 2026-12-02 | **Non-watertight meshes the slicer handles → WARN, not REJECT.** REJECT only for zero/invalid volume or slicer failure. WARN text notes the slicer may auto-repair minor defects. | Many good real-world STLs aren't perfectly watertight. |
| 5 | 2026-12-02 | **Sales tax via Stripe Tax.** Pickup orders use the shop address. Out-of-state shipments (post-POC) go `on_hold` for review. | Rate tables are error-prone; Utah taxes by destination for in-state sales. Owner to confirm details with a CPA; a Utah sales tax license is needed before live sales. |
| 6 | 2026-12-02 | **Multi-color only via 3MF** (painted / per-object colors); deferred past the POC. | STLs carry no color. |
| 7 | 2026-12-02 | **Material flags:** `ams_compatible` (TPU = false), `needs_drying`, `abrasive`. Post-POC: route or reject files by printer capability. | |
| 8 | 2026-12-02 | **Terms acceptance** stored with timestamp and terms version at checkout. Placeholder terms text; owner gets it reviewed before launch. | "No refunds for file problems" needs written acceptance to hold up against chargebacks. |
| 9 | 2026-12-02 | **Direct browser → Supabase Storage uploads** with signed upload URLs. | Vercel's ~4.5 MB request body limit. |
| 10 | 2026-12-02 | **Repo** `summitp10420/utahprinteddoodads` (private), monorepo with `spike/ worker/ supabase/ web/`. Local clone at `C:\Users\parke\Projects\utahprinteddoodads`. | |
| 11 | 2026-12-02 | **Pricing:** cost estimates + **20% markup**, all config-driven. Machine rate computed from purchase price, lifetime hours, power, electricity, maintenance and failure rate (PLAN.md §4). | Owner: "make estimates, build in a 20% margin for our current known costs." Printer price ($1,800) and power (0.35 kW) are **placeholders**; owner to supply real values. Note: no labor beyond the $5 handling fee. |
| 12 | 2026-12-02 | **Shipping deferred.** Local pickup only in the POC. Schema still has `boxes` / `shipments`. Shippo vs EasyPost undecided. | Owner: "not ready to go down that rabbit hole yet." |
| 13 | 2026-12-02 | **Quantity = N × single-part price**, max N = copies that fit on one plate. Handling fee once per order. | |
| 14 | 2026-12-02 | **Reprints** for failures on our side are at our cost; each attempt is a `print_jobs` row. | |
| 15 | 2026-12-02 | **Customers:** guest checkout. Supabase anonymous sign-in on page load (RLS keys on `auth.uid()`), upgraded with email + magic link at checkout. | |
| 16 | 2026-12-02 | **Email:** Gmail SMTP from the owner's Gmail with an app password (`SMTP_*`, `EMAIL_FROM`, `ADMIN_EMAIL` env vars). Switch to a McBrier Tools LLC domain later. | Owner's choice for the POC. |
| 17 | 2026-12-02 | **Admin:** only the owner, a Supabase Auth user with `app_metadata.role = 'admin'`. | |
| 18 | 2026-12-02 | **File limits:** 100 MB, 2M triangles, STL/3MF/OBJ (no STEP), one model per order. | Defaults accepted. |
| 19 | 2026-12-02 | **POC materials:** Bambu PLA Basic, Black and White. | Will expand later. |
| 20 | 2026-12-02 | **No Railway.** Worker runs on the desktop. | |
| 21 | 2026-12-02 | **Spec changes re-slice** (debounced, "Recalculating…" shown); only a completed-slice quote can be paid. Instant heuristic estimates are a later improvement. | |
| 22 | 2026-12-02 | **Development moves to a local Claude Code session on the Windows desktop.** | Cloud sessions can't reach the Bambu Studio install; Remote Control folder sharing to cloud sessions didn't work on this Windows setup. |
| 23 | 2026-12-02 | **Keep a user manual for the owner** (`docs/OPERATIONS.md`): procedures and a common-commands list, updated as each phase lands. Known bugs go in `docs/KNOWN_BUGS.md`. | Owner: "as we go, we should be building and keeping up to date a procedure document, and common commands list. Basically a user manual for me." |
| 24 | 2026-12-02 | **Order minimum lowered to $5.00** (`order_minimum_cents` = 500, config version 2). | Owner: so settings visibly change the price and the pricing tools can be verified (KB-16). With the $5 handling fee the minimum now rarely applies. |
| 25 | 2026-12-02 | **Test pickup address** 100 Test Street, Salt Lake City, UT 84103 in `locations.address` (marked TEST). | Owner: "use a generic Utah 84103 address for testing." Replace before live sales. |
| 26 | 2026-12-02 | **Deploy the website to Vercel (Hobby)** for the POC. | Owner OK. Hobby is non-commercial: move to Pro before real sales (DECISIONS #1). |
| 27 | 2026-12-03 | **Order emails use a signed private link** to the order page (no login) instead of a Supabase magic link (changes #15). | Supabase's built-in email is limited to ~2 messages/hour; Gmail SMTP + signed links work the same for the customer. Owner tested it (UPD-1004). |
| 28 | 2026-12-03 | **Order emails go to the customer and to `ADMIN_EMAIL`** (owner's Gmail, set in env vars only). | Owner: "For ADMIN_EMAIL use …" (kept out of the repo per CLAUDE.md). |
| 29 | 2026-12-03 | **Admin sign-in by emailed one-time link** (no password), only for accounts with the admin role. Owner's admin account created for the address they gave (stored in Supabase only). | Owner: "admin email is …, build it." Links go through Gmail (KB-25). |
| 30 | 2026-12-03 | **Materials catalog:** an admin Materials page; materials are added from the Bambu profiles the worker reports, test-sliced before customers see them, and **retired instead of deleted**. Inventory = catalog only for now (in/out of stock, no gram tracking). | Owner: "A for now". Database additions approved ("Yep, do it"). |
| 31 | 2026-12-03 | **Economy quotes use the cheapest offered material** (lowest cost per gram that's in stock, verified, not retired). | Owner: "default for economy would be lowest cost". |
| 32 | 2026-12-03 | **Pricier filaments cost more through cost per gram × markup**; no per-material surcharge. | Owner: "More expensive filaments should cost more to print. With a margin in place as well." The global markup applies to each material's own cost. |
| 33 | 2026-12-03 | **Quotes are sliced for a configured build plate** (`printer.bed_type`, default Textured PEI). | Needed for PETG/ABS (KB-27); the owner to confirm the actual plate. |
| 34 | 2026-12-03 | **Phase 7 parked until the X2D arrives** and the owner is comfortable printing with it. Then: calibrate grams/time/power against real prints, prove the sliced 3MF prints (KB-3), revisit pricing (KB-16, KB-2) and Phase 7. | Owner: "Lets park phase 7 until printer arrives and we get used to printing with it." Email-driven inventory updates to be planned in a separate session. |
| 35 | 2026-12-26 | **The owner picks the Economy material** in Prices & settings (`economy_material_id`); "Automatic" keeps #31 (cheapest offered). If the chosen material isn't offered, the cheapest is used. Supersedes #31 as the default. | With 15 materials, the cheapest was a refill (PLA Basic Yellow) or PETG, not the sensible default. Owner: "Make the update." |
| 36 | 2026-12-26 | **Cost per gram = regular Bambu store price per kg ÷ 1000**, not the sale price paid (gifts priced like the nearest equivalent). Genuine Bambu filaments with a matching X2D profile may be added **without a test slice**. | Owner: "Choose regular prices for all, and skip test slicing. These are all genuine bambulabs materials." Sale prices would underprice once restocked at full price. |


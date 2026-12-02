# Utah Printed Doodads — Plan (proof of concept)

> "Your file, your specs, your doodad." Instant-quote 3D printing for McBrier Tools LLC, Salt Lake City, UT.

Status: **draft for review**. Nothing is built yet. Each phase ends with a stop-and-report.

## 1. Scope of this build

This is a **proof of concept** with one printer and one operator. Goal: a customer can upload a model, choose specs, get a quote from a real slice, pay with Stripe (test mode), and the job shows up in an admin queue for manual review.

| In the POC | Deferred (post-POC) |
|---|---|
| One printer (Bambu Lab X2D, home) | Second printer (cousin's H2D, CA), printer-capability routing |
| Black and White PLA Basic only | More materials/colors, multi-color (3MF only), clean supports pricing tuning |
| Local pickup only | Shipping (boxes, Shippo/EasyPost, labels, dimensional weight) |
| Stripe Checkout (test mode) + Stripe Tax | Live payments |
| Gmail SMTP from the owner's address | Transactional provider on a company domain |
| Free tiers (Vercel Hobby, Supabase Free) | Vercel Pro, Supabase Pro before any real sales |
| Worker offline → "down for maintenance, come back later" | Queue-and-email quotes when the worker is offline |
| Manual printing from Bambu Studio | Printer control (MQTT/Developer Mode) through the `printer_control` seam |

The schema is still built for multiple printers, materials, shipping and tax so those can be added without migrations that break things.

## 2. Architecture

```
 Browser ──HTTPS──▶ Next.js on Vercel (UI + server routes)
    │                      │  service role key (server only)
    │ signed upload URL     ▼
    └────────────────▶ Supabase: Postgres (RLS on every table)
                         Storage: uploads/ (private), sliced/ (private)
                                   ▲
                outbound HTTPS only │  poll + heartbeat
                                   │
              Windows desktop (home LAN): Python worker
                - intake filter (trimesh, pymeshlab)
                - Bambu Studio 2.9.2.62 CLI (OrcaSlicer fallback)
                - writes results back, uploads sliced 3MF
 Stripe Checkout ◀──── server route; webhook ────▶ Next.js /api/stripe/webhook
```

Key decisions:

- **Uploads go straight from the browser to Supabase Storage** via signed upload URLs (Vercel caps request bodies at ~4.5 MB).
- **Customer identity:** Supabase anonymous sign-in when the page loads, so RLS can key on `auth.uid()` from the first upload. At checkout the customer gives an email and the anonymous user is upgraded (magic link to view the order later). Admin is a normal Supabase Auth user with an `admin` role (only the owner for now).
- **Work queue in Postgres.** The worker claims tasks with a `claim_worker_task()` function (`FOR UPDATE SKIP LOCKED`) using the service role key. No inbound ports on the desktop.
- **Worker heartbeat.** The worker updates `worker_heartbeats` every ~15 s. If the latest heartbeat is older than 60 s, the web app shows *"Our print server is down for maintenance. Please come back later."* and doesn't accept uploads.
- **Money is integer cents everywhere.** Every quote stores a frozen snapshot of the rates it used, so later rate changes never change an existing quote.
- **Domain is configurable:** `NEXT_PUBLIC_SITE_URL` env var; no hardcoded URLs. Dev: `utahprinteddoodads.vercel.app`; later `utahprinteddoodads.com`. The WordPress site links in.

## 3. Quote flow

1. Customer drops a file (STL / 3MF / OBJ, ≤100 MB, ≤2M triangles). The browser shows a 3D preview and dimensions right away (three.js, client-side).
2. File goes to Storage; an `uploads` row and a `filter` task are created.
3. Worker runs the **intake filter**: PASS / WARN / REJECT, each with reasons (see §5).
4. On PASS (or WARN), the worker **slices** with the customer's specs, or the clearly labeled **Economy** preset if none were picked.
5. Worker writes back grams, print time, bounding box, slicer warnings, and uploads the sliced 3MF.
6. The page shows the quote: line items, the settings actually used, warnings that need an "I accept" tick.
7. **When the customer changes a spec**, the app requests a re-slice (debounced) and shows "Recalculating…" (typically 20–90 s). Only a quote from a completed slice can be paid. *(Instant heuristic estimates while the re-slice runs are a possible later improvement.)*
8. Checkout: email, terms acceptance (stored with timestamp and terms version), WARN acceptances, then Stripe Checkout. Quote expires after 7 days.
9. Stripe webhook marks the order paid → order goes to **manual review** in the admin queue → owner approves, prints from Bambu Studio, marks printed → ready for pickup → completed.

### Quantity
Price = N × single-part price (handling fee applied once per order). Max N = the number of copies that fit on one plate. The worker works that out by arranging N copies on the plate with the slicer's arrange. The single-part slice is what gets priced.

### Uploaded 3MF projects
Print settings in the file (layer height, infill, walls, supports, per-object settings) are honored. The worker always **forces our X2D machine profile**, **removes custom G-code**, and **maps filaments to in-stock materials**. Unmappable filament → WARN or REJECT.

## 4. Pricing (config-driven, starting estimates)

All values live in the `config` table / `materials` table. **These are my estimates. Check every one against your real costs.**

Formula (per part, then × quantity):

```
material   = grams_total × material.cost_per_g × (1 + waste_factor) × markup
machine    = print_hours × machine_rate
subtotal   = (material + machine) × quantity + handling_fee (+ clean_supports_fee if chosen)
total      = max(subtotal, order_minimum) + sales tax (Stripe Tax)
```

`machine_rate` is computed from config, not typed in:

```
machine_rate = (purchase_price / lifetime_hours + power_kw × electricity_per_kwh + maintenance_per_hour)
               / (1 − failure_rate) × markup
```

| Config key | Starting value | Basis |
|---|---|---|
| `markup` | 1.20 | Your "20% over known costs" |
| PLA Basic `cost_per_g` | $0.020 | ~$20/kg spool |
| `waste_factor` | 0.10 | purge / AMS waste / brims |
| `printer_purchase_price` | $1,800 | **placeholder — enter what you paid** |
| `printer_lifetime_hours` | 5,000 | conservative |
| `power_kw` | 0.35 | average draw with heated bed/chamber; measure with a plug meter |
| `electricity_per_kwh` | $0.11 | approx. Rocky Mountain Power residential |
| `maintenance_per_hour` | $0.15 | nozzles, plates, belts, lubricant |
| `failure_rate` | 0.10 | built into machine rate |
| → `machine_rate` | **≈ $0.73/hr** | computed |
| `handling_fee` | $5.00 | review + plate removal + bagging labor |
| `order_minimum` | $10.00 | |
| `quote_ttl_days` | 7 | |

**Plain warning:** cost + 20% has no line for your time except the handling fee. Example: 50 g, 3 h part ≈ $1.32 material + $2.19 machine + $5 handling = $8.51 → bumped to the $10 minimum. That covers costs, not a business. Fine for a POC; revisit before launch.

## 5. Intake filter rules

Defaults in config (`filter.*`); every outcome stored with machine-readable codes and human text.

**REJECT**
- `bad_file_type`, `unparseable`, `file_too_large` (>100 MB), `too_many_triangles` (>2M)
- `zero_or_negative_volume`
- `exceeds_build_volume` — can't fit 256×256×261 mm (or 235.5×256×256 mm when both nozzles are needed) in any of the tested orientations
- `slicer_failed` — the slicer errored or produced no output
- `unmappable_filament` (3MF) when no in-stock material is close enough

**WARN** (customer must tick "I accept"; stored with timestamp)
- `units_suspect_inches` (max dim < ~10 mm) — offers one-click ×25.4 rescale (stored as `scale_applied`; the only "change" we ever make, and only with consent)
- `units_suspect_micrometers` (max dim > ~1000 mm) — offers ×0.001
- `not_watertight_slicer_ok` — mesh has holes but the slicer handled it; text notes the slicer may auto-repair minor defects
- `inconsistent_normals`, `self_intersections`
- `multiple_bodies`
- `thin_walls` (< ~0.8 mm)
- `large_overhang_area` — suggests clean supports
- `small_base_contact`

**PASS** → straight to slicing.

Test corpus: generated STLs (trimesh primitives + deliberately broken meshes) checked into `worker/tests/corpus/`, with a pytest case for every rule above.

## 6. Tax

- **Stripe Tax** calculates tax at checkout. You register Utah in the Stripe Tax dashboard.
- Local pickup: the shop's address is passed as the delivery address, so the Salt Lake City rate applies.
- Product tax code: general tangible goods (confirm with your CPA).
- When shipping is added: any non-Utah destination puts the order `on_hold` for your review.
- Utah requires a sales tax license before you collect tax for real — needed before going live, not for test mode.

## 7. Email (POC)

Sent with Gmail SMTP using an **app password** for the owner's Gmail account (env var, never committed). Messages: quote ready, order confirmation/receipt (shows settings used), order status changes, admin "new paid order" alert. The `EMAIL_FROM` / `ADMIN_EMAIL` env vars make it easy to switch to a company domain later.

## 8. Repo layout

```
utahprinteddoodads/
  PLAN.md  SCHEMA.md  README.md  .gitignore
  spike/        Phase 0 scripts + findings
  worker/       Python: intake filter, slicer wrapper, poller, Windows service
  supabase/     migrations/, seed.sql, storage policies, tests
  web/          Next.js app
```

Secrets: `worker/.env`, `web/.env.local`. Both gitignored; `.env.example` files are committed.

## 9. Phases

Each phase ends with a stop-and-report: what was built, how it was tested, what's next.

### Phase 0 — Slicer spike (riskiest assumption)
Runs on your Windows desktop through a Remote Control connection.
1. Find the installed X2D machine/process/filament profiles in Bambu Studio 2.9.2.62 (`resources\profiles\BBL\`) and record their exact names. This also confirms the X2D's real specs.
2. Slice a test STL headlessly with `bambu-studio.exe --slice` using the X2D machine profile + 0.20 mm Standard process + PLA Basic filament.
3. Parse grams and print time from the output (`slice_info.config` / result JSON in the exported 3MF); bounding box from trimesh.
4. Repeat for 0.24 / 0.12 layers (the X2D has no 0.28 mm system process), tree supports, infill/wall overrides, auto-orient, N copies arranged, dual-nozzle support.
5. If the Bambu CLI can't do it reliably, try OrcaSlicer CLI.
6. Output: `spike/FINDINGS.md` with working command lines, timings, and anything that doesn't work.

**Go/no-go:** if neither CLI can slice headlessly with X2D profiles, we rethink before writing anything else.

### Phase 1 — Intake filter + test corpus
`worker/intake/` as a pure library (no Supabase dependency), corpus generator, pytest for every rule. Can mostly be built in the cloud session; final run on the desktop.

### Phase 2 — Supabase schema, migrations, RLS, storage
Per SCHEMA.md. Create the Supabase project (free tier) only after you approve. Migrations in `supabase/migrations/`, RLS tests that prove an anonymous user can't read another user's rows.

### Phase 3 — Desktop worker
Poll/claim tasks, run the filter, slice, write back, upload sliced 3MF, heartbeat, retries, logs. Runs as a Windows background service (NSSM or Task Scheduler at logon; to be decided in Phase 3).

### Phase 4 — Web UI
Upload + 3D preview + dimensions, unit warning with rescale, spec form, quote display with line items and settings used, WARN acceptances, maintenance banner when the worker is offline.

### Phase 5 — Checkout + email
Stripe Checkout (test mode) with Stripe Tax, webhook → payment + order status, terms acceptance, confirmation emails. *(Shipping removed from this phase for the POC.)*

### Phase 6 — Admin queue
Review, approve/refuse (with reason and refund), mark printing/printed/ready/completed, notes, attempt/failure logging, rate/config editor, material stock toggles.

### Phase 7 — Deferred (not scheduled)
Shipping, second printer + capability routing, multi-color, live payments, paid tiers, instant estimates, printer control.

## 10. Accounts and costs for the POC

| Service | Tier | Cost | Needed by |
|---|---|---|---|
| GitHub | private repo | free | now |
| Supabase | Free | $0 | Phase 2 |
| Vercel | Hobby | $0 | Phase 4 |
| Stripe | test mode | $0 | Phase 5 |
| Gmail | app password | $0 | Phase 5 |

I'll ask before creating any of these projects or anything that costs money.

## 11. Open items for you

- Real printer purchase price and power draw (affects machine rate).
- Your shop pickup address (for Stripe Tax and the receipt). It goes in config, not in code.
- Terms of service text (I'll draft a placeholder; have it reviewed before launch).

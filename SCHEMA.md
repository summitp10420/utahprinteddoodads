# Utah Printed Doodads — Schema (draft for review)

Postgres on Supabase. Conventions:

- `id uuid primary key default gen_random_uuid()` on every table; `created_at timestamptz default now()`; `updated_at` maintained by trigger where rows change.
- Money: `bigint` **cents**. Lengths: `numeric` mm. Mass: `numeric` grams. Time: `integer` seconds.
- Enums as Postgres `enum` types (listed at the end).
- **RLS enabled on every table.** "Owner" = `auth.uid()` matches `customers.auth_user_id` through the row's customer. "Admin" = `auth.jwt() -> 'app_metadata' ->> 'role' = 'admin'` (helper function `is_admin()`). The worker and server routes use the service role, which bypasses RLS. The service role key is never sent to the browser.
- Customers write only through server routes (validated) except where noted; direct browser writes are limited on purpose.

## 1. People

### customers
| column | type | notes |
|---|---|---|
| auth_user_id | uuid unique → auth.users | anonymous user at first, upgraded at checkout |
| email | citext null | set at checkout |
| name | text null | |
| phone | text null | |
| is_anonymous | boolean default true | |
| stripe_customer_id | text null | |

RLS: owner select/update own row (name, phone only); admin all.

### admin_notes
Free-form notes on any entity: `entity_type text`, `entity_id uuid`, `author_id uuid`, `body text`. RLS: admin only.

## 2. Equipment and materials

### printers
| column | type | notes |
|---|---|---|
| name | text | "X2D #1" |
| model | text | `X2D`, `H2D`, … |
| location_id | uuid → locations | |
| status | printer_status | `active` / `maintenance` / `retired` |
| build_volume_single_mm | numeric[3] | 256,256,261 |
| build_volume_dual_mm | numeric[3] null | 235.5,256,256 |
| nozzle_count | int | 2 |
| nozzle_diameter_mm | numeric | 0.4 |
| nozzle_material | text | `hardened_steel` |
| has_ams | boolean | |
| capabilities | jsonb | enclosure, heated chamber, max temps, etc. (used for future routing) |
| control_adapter | text default `manual` | seam for future MQTT/LAN control |
| cost_inputs | jsonb | purchase price, lifetime hours, power kW (feeds machine rate) |

### locations
`name`, `address jsonb`, `state char(2)`, `is_pickup_point boolean`, `operator text` (e.g. "owner", "contract: cousin"). Pickup address used for Stripe Tax on pickup orders. RLS: public can read `name`, city/state of pickup points through a view; admin all.

### slicer_profiles
| column | type | notes |
|---|---|---|
| printer_model | text | `X2D` |
| kind | profile_kind | `machine` / `process` / `filament` |
| name | text | exact Bambu profile name (found in Phase 0) |
| slicer | text | `bambu_studio` / `orca` |
| slicer_version | text | `2.9.2.62` |
| preset_key | text null | `economy`, `draft_024`, `standard_020`, `fine_012` for process profiles |
| overrides | jsonb | our tweaks applied on top |
| active | boolean | |

### materials
| column | type | notes |
|---|---|---|
| type | text | PLA, PETG, ABS, ASA, TPU, PC, PA, PA-CF, … |
| brand_line | text | "Bambu PLA Basic" |
| color_name | text | Black |
| color_hex | text | #000000 |
| density_g_cm3 | numeric | |
| cost_per_g_cents | numeric(10,4) | your cost; price = cost × waste × markup from config |
| in_stock | boolean | only in-stock materials are offered |
| ams_compatible | boolean | TPU = false |
| needs_drying | boolean | adds lead time note |
| abrasive | boolean | needs hardened nozzle |
| filament_profile_id | uuid → slicer_profiles | |
| display_order | int | |

RLS: public select where `in_stock`; admin all.

### printer_materials
`printer_id`, `material_id`, `slot text null` (AMS slot), `loaded boolean`. What a printer can print right now (future routing). Admin only.

## 3. Uploads and analysis

### uploads
| column | type | notes |
|---|---|---|
| customer_id | uuid → customers | |
| storage_path | text | `uploads/{customer_id}/{upload_id}/original.ext` |
| original_filename | text | |
| file_type | text | stl / 3mf / obj |
| size_bytes | bigint | |
| sha256 | text | dedupe + integrity |
| triangle_count | int null | |
| original_units_guess | text null | mm / inch / um |
| scale_applied | numeric default 1 | only changed with customer consent (×25.4, ×0.001) |
| bbox_mm | numeric[3] null | after scale |
| volume_mm3 | numeric null | |
| body_count | int null | |
| has_embedded_settings | boolean | 3MF projects |
| status | upload_status | see state machine |

RLS: owner select own; insert only through server route (which issues the signed upload URL); admin all.

### spec_selections
One row per set of specs a customer tried (immutable; a change creates a new row).

| column | type | notes |
|---|---|---|
| upload_id | uuid | |
| material_id | uuid | |
| layer_preset | text | `draft_024` / `standard_020` / `fine_012` / `economy` |
| infill_pct | int | |
| wall_count | int | |
| supports | support_mode | `auto` / `tree` / `none` |
| orientation | orientation_mode | `as_uploaded` / `auto` |
| quantity | int | 1..max_per_plate |
| clean_supports | boolean | |
| multi_color | boolean | (deferred; 3MF only) |
| use_embedded_3mf_settings | boolean | |
| is_economy_default | boolean | true when the customer left specs blank |
| spec_hash | text | dedupes identical slice requests |

RLS: owner select/insert own (through their upload); admin all.

### filter_results
`upload_id`, `outcome filter_outcome` (`pass`/`warn`/`reject`), `filter_version text`, `metrics jsonb` (dims, volume, watertight, normals, thinnest wall, overhang area, base contact), `ran_at`, `duration_ms`.

### filter_findings
One row per reason: `filter_result_id`, `code text` (e.g. `thin_walls`), `severity` (`warn`/`reject`), `message text`, `details jsonb`, `requires_acceptance boolean`.

### finding_acceptances
`filter_finding_id`, `customer_id`, `accepted_at timestamptz`, `ip inet null`, `user_agent text null`. Immutable. RLS: owner insert/select own; admin select.

### slice_results
| column | type | notes |
|---|---|---|
| upload_id | uuid | |
| spec_selection_id | uuid | |
| printer_model | text | sliced for model (and profiles) — not a specific printer |
| profile_ids | uuid[] | machine/process/filament used |
| slicer, slicer_version | text | |
| status | slice_status | `queued` / `running` / `succeeded` / `failed` |
| grams_total | numeric | part + supports + waste the slicer reports |
| grams_model | numeric | part only (for shipping weight later) |
| grams_support | numeric | |
| print_time_s | int | |
| max_per_plate | int null | |
| bbox_mm | numeric[3] | as oriented for printing |
| settings_used | jsonb | the actual effective settings, shown on quote + receipt |
| slicer_warnings | jsonb | |
| sliced_3mf_path | text null | `sliced/{upload_id}/{slice_id}.3mf` |
| error | text null | |

RLS: owner select own (not the storage path); admin all.

## 4. Quotes, orders, money

### quotes
| column | type | notes |
|---|---|---|
| customer_id, upload_id, spec_selection_id, slice_result_id | uuid | |
| line_items | jsonb | `[{kind:'material', qty, unit_cents, total_cents, label}, …]` |
| subtotal_cents | bigint | |
| minimum_adjustment_cents | bigint | |
| tax_cents | bigint null | filled from Stripe Tax at checkout |
| shipping_cents | bigint default 0 | |
| total_cents | bigint | |
| rates_snapshot | jsonb | all config + material rates used, frozen |
| config_version | int | |
| expires_at | timestamptz | now + quote_ttl_days |
| status | quote_status | `active` / `expired` / `converted` / `superseded` |

Computed **only on the server** (service role). RLS: owner select own; admin all.

### orders
| column | type | notes |
|---|---|---|
| order_number | text unique | human-friendly, e.g. `UPD-1042` |
| customer_id | uuid | |
| quote_id | uuid unique | |
| status | order_status | see state machine |
| fulfillment | fulfillment_method | `pickup` (POC) / `ship` |
| pickup_location_id | uuid null | |
| ship_to | jsonb null | |
| needs_review_reason | text[] | e.g. `out_of_state`, `warn_accepted` |
| terms_version | text | |
| terms_accepted_at | timestamptz | |
| refused_reason | text null | |
| status_changed_at | timestamptz | |

RLS: owner select own; admin all. Status changes only through server routes / `transition_order()` function, which enforces the state machine and writes the audit log.

### order_status_history
`order_id`, `from_status`, `to_status`, `actor_id uuid null`, `actor_kind` (`customer`/`admin`/`system`/`stripe`), `note`. RLS: owner select own; admin all.

### payments
`order_id`, `stripe_checkout_session_id unique`, `stripe_payment_intent_id`, `amount_cents`, `tax_cents`, `currency`, `status payment_status` (`pending`/`succeeded`/`failed`/`refunded`/`partially_refunded`), `refunded_cents`, `raw_event_ids text[]`.

### stripe_events
`event_id text unique`, `type`, `payload jsonb`, `processed_at`. Webhook idempotency. Service role only (no RLS policies = no client access).

## 5. Production

### print_jobs
| column | type | notes |
|---|---|---|
| order_id | uuid | |
| printer_id | uuid null | assigned printer |
| slice_result_id | uuid | the file to print |
| status | print_job_status | `queued` / `assigned` / `printing` / `succeeded` / `failed` / `canceled` |
| attempt | int | 1, 2, … (each reprint = new row with attempt+1) |
| failure_reason | text null | |
| failure_category | text null | `printer`, `material`, `file`, `operator` (file = customer responsibility) |
| started_at, finished_at | timestamptz | |
| actual_grams | numeric null | optional, from Bambu Studio after print |
| control_ref | text null | future printer-control job id |

RLS: admin only (customers see order status, not jobs).

## 6. Shipping (schema now, used post-POC)

### boxes
`name`, `inner_dims_mm numeric[3]`, `tare_grams`, `padding_mm`, `cost_cents`, `active`.

### shipments
`order_id`, `box_id`, `weight_grams`, `dims_mm`, `carrier`, `service`, `rate_cents`, `label_cost_cents`, `tracking_number`, `label_url`, `provider` (`shippo`/`easypost`), `provider_ids jsonb`, `status`.

RLS: owner select own shipments (tracking); admin all.

## 7. Config, worker, audit

### config
Typed key/value with versioning.

| column | type | notes |
|---|---|---|
| key | text | `markup`, `handling_fee_cents`, `order_minimum_cents`, `quote_ttl_days`, `filter.max_file_mb`, … |
| value | jsonb | |
| version | int | increments on each change |
| valid_from | timestamptz | |
| is_current | boolean | one current row per key (partial unique index) |
| updated_by | uuid | |

Changes never overwrite; a new row is inserted and the old one flagged `is_current = false`. RLS: public select of a safe subset through a view (`public_config`); admin all.

### worker_tasks
| column | type | notes |
|---|---|---|
| kind | task_kind | `filter` / `slice` / `max_per_plate` |
| upload_id | uuid | |
| spec_selection_id | uuid null | |
| status | task_status | `pending` / `claimed` / `done` / `failed` |
| priority | int | |
| attempts | int | |
| max_attempts | int default 3 | |
| claimed_by | text null | worker id |
| claimed_at | timestamptz | stale claims (>10 min) are reclaimed |
| last_error | text | |

Worker claims with `claim_worker_task(worker_id)` (security definer, `FOR UPDATE SKIP LOCKED`). Service role only.

### worker_heartbeats
`worker_id text primary key`, `hostname`, `version`, `slicer_version`, `last_seen_at`, `status jsonb`. The web app reads `worker_online()` (security definer → boolean) to decide whether to show the maintenance message.

### audit_log
`actor_id`, `actor_kind`, `action text`, `entity_type`, `entity_id`, `before jsonb`, `after jsonb`, `at`. Written by triggers on orders, payments, config, materials, print_jobs. Append-only (no update/delete policy). Admin select only.

### terms_versions
`version text unique`, `body_md text`, `effective_at`. Public select.

## 8. State machines

**upload_status:** `uploaded → filtering → (rejected | awaiting_acceptance | ready_to_slice) → slicing → (sliced | slice_failed)`
A re-slice for new specs goes back through `slicing`.

**order_status:**
```
awaiting_payment ─▶ paid ─▶ in_review ─▶ approved ─▶ printing ─▶ printed ─▶ ready_for_pickup ─▶ completed
       │                       │  │                    │                 └▶ shipped ─▶ completed (post-POC)
       ▼                       │  ▼                    ▼
   canceled/expired            │ on_hold ─▶ in_review  failed_print ─▶ approved (reprint)
                               ▼
                         refused ─▶ refunded
```
`transition_order(order_id, to_status, note)` rejects any transition not in this graph.

## 9. Storage buckets

| bucket | public | path | access |
|---|---|---|---|
| `uploads` | no | `{customer_id}/{upload_id}/original.{ext}` | browser uploads via signed upload URL from server route; owner reads via short-lived signed URL (for the preview); worker reads with service role |
| `sliced` | no | `{upload_id}/{slice_result_id}.3mf` | worker writes; admin downloads via signed URL; customers never |

Storage policies: no direct `select`/`insert` for `anon`/`authenticated` roles except owner `select` on their own `uploads/{customer_id}/…` prefix.

## 10. Enum types

`printer_status, profile_kind, upload_status, support_mode, orientation_mode, filter_outcome, slice_status, quote_status, order_status, fulfillment_method, payment_status, print_job_status, task_kind, task_status, actor_kind`.

## 11. Seed data (POC)

- Location: home (Salt Lake City, UT), pickup point. Address entered by you.
- Printer: X2D #1 with the specs from PLAN.md (corrected by Phase 0 findings).
- Slicer profiles: names from Phase 0.
- Materials: Bambu PLA Basic Black, Bambu PLA Basic White (`in_stock = true`).
- Config: values from PLAN.md §4.
- Terms: placeholder v0.1.

## 12. Phase 2 implementation notes

Where the migrations (`supabase/migrations/`) differ from the draft above, and why:

- `customers.email` is `text` stored lowercased (check constraint) instead of `citext`. citext's functions would sit in `public` and conflict with locking down function grants.
- Added `locations.city` (public pickup info without exposing the street address), `config.is_public` (which keys `public_config()` returns), `filter_results.scale_applied`, `worker_tasks.finished_at`, and enum `finding_severity` (`warn`/`reject`). `actor_kind` also has `worker`.
- `public_config` and public pickup info are security-definer **functions** (`public_config()`, `pickup_locations()`) rather than views, to avoid security-definer views.
- Preset keys are `economy` / `draft_024` / `standard_020` / `fine_012`. Seeded `economy` = `0.24mm Standard @BBL X2D` at Bambu's defaults until the owner defines it.
- `slice_results` has a check that a `succeeded` slice has `grams_total > 0` and `print_time_s > 0` (KNOWN_BUGS KB-4).
- Customer inserts into `spec_selections` must have `clean_supports = false` and `multi_color = false` (KB-1).
- `finish_worker_task(task, worker, ok, error)` complements `claim_worker_task()`. Failed tasks retry until `max_attempts`.
- Order numbers come from a sequence starting at `UPD-1001`.

## 13. Materials catalog (migration `…033838_materials_catalog`, 2026-12-03, owner-approved)

- `materials.retired` (hidden everywhere except history; materials are never deleted), `materials.verified_at` / `verify_error` (result of the worker's test slice). Customers see `in_stock and not retired and verified_at is not null`.
- `filament_profiles_available`: Bambu filament profiles the worker can slice with on the X2D (name, type, vendor, density, list price, support flag), replaced by the worker at startup. Admin read only.
- `task_kind` gains `verify_material`; `worker_tasks.upload_id` is nullable and `material_id` was added. A check requires `material_id` for verify tasks and `upload_id` for all others.
- Config `printer.bed_type` (string) is the build plate used for slicing (KB-27).


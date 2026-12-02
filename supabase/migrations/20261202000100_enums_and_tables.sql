-- Utah Printed Doodads: types and tables (SCHEMA.md, with Phase 0/1 corrections).
-- Conventions: uuid ids, money in integer cents (bigint), mm / grams numeric, time in seconds.

-- ------------------------------------------------------------------ enums
create type printer_status     as enum ('active', 'maintenance', 'retired');
create type profile_kind       as enum ('machine', 'process', 'filament');
create type upload_status      as enum ('uploaded', 'filtering', 'rejected', 'awaiting_acceptance',
                                        'ready_to_slice', 'slicing', 'sliced', 'slice_failed');
create type support_mode       as enum ('auto', 'tree', 'none');
create type orientation_mode   as enum ('as_uploaded', 'auto');
create type filter_outcome     as enum ('pass', 'warn', 'reject');
create type finding_severity   as enum ('warn', 'reject');
create type slice_status       as enum ('queued', 'running', 'succeeded', 'failed');
create type quote_status       as enum ('active', 'expired', 'converted', 'superseded');
create type order_status       as enum ('awaiting_payment', 'paid', 'in_review', 'on_hold', 'approved',
                                        'printing', 'printed', 'failed_print', 'ready_for_pickup',
                                        'shipped', 'completed', 'canceled', 'expired', 'refused', 'refunded');
create type fulfillment_method as enum ('pickup', 'ship');
create type payment_status     as enum ('pending', 'succeeded', 'failed', 'refunded', 'partially_refunded');
create type print_job_status   as enum ('queued', 'assigned', 'printing', 'succeeded', 'failed', 'canceled');
create type task_kind          as enum ('filter', 'slice', 'max_per_plate');
create type task_status        as enum ('pending', 'claimed', 'done', 'failed');
create type actor_kind         as enum ('customer', 'admin', 'system', 'stripe', 'worker');

-- ------------------------------------------------------------------ 1. people
create table customers (
  id                 uuid primary key default gen_random_uuid(),
  auth_user_id       uuid unique references auth.users (id) on delete set null,
  email              text check (email = lower(email)),  -- stored lowercased
  name               text,
  phone              text,
  is_anonymous       boolean not null default true,
  stripe_customer_id text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table admin_notes (
  id          uuid primary key default gen_random_uuid(),
  entity_type text not null,
  entity_id   uuid not null,
  author_id   uuid references auth.users (id) on delete set null,
  body        text not null,
  created_at  timestamptz not null default now()
);
create index on admin_notes (entity_type, entity_id);

-- ------------------------------------------------------------------ 2. equipment and materials
create table locations (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  address         jsonb not null default '{}',  -- street address entered at runtime, never committed
  city            text,
  state           char(2),
  is_pickup_point boolean not null default false,
  operator        text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table printers (
  id                     uuid primary key default gen_random_uuid(),
  name                   text not null,
  model                  text not null,
  location_id            uuid references locations (id),
  status                 printer_status not null default 'active',
  build_volume_single_mm numeric[] not null check (array_length(build_volume_single_mm, 1) = 3),
  build_volume_dual_mm   numeric[] check (build_volume_dual_mm is null or array_length(build_volume_dual_mm, 1) = 3),
  nozzle_count           int not null default 1,
  nozzle_diameter_mm     numeric not null default 0.4,
  nozzle_material        text,
  has_ams                boolean not null default false,
  capabilities           jsonb not null default '{}',
  control_adapter        text not null default 'manual',  -- seam for future printer control
  cost_inputs            jsonb not null default '{}',
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

create table slicer_profiles (
  id             uuid primary key default gen_random_uuid(),
  printer_model  text not null,
  kind           profile_kind not null,
  name           text not null,           -- exact Bambu profile name (spike/FINDINGS.md)
  slicer         text not null default 'bambu_studio',
  slicer_version text not null,
  preset_key     text check (preset_key in ('economy', 'draft_024', 'standard_020', 'fine_012')),
  overrides      jsonb not null default '{}',
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique nulls not distinct (slicer, slicer_version, printer_model, kind, name, preset_key)
);

create table materials (
  id                  uuid primary key default gen_random_uuid(),
  type                text not null,
  brand_line          text not null,
  color_name          text not null,
  color_hex           text not null check (color_hex ~ '^#[0-9A-Fa-f]{6}$'),
  density_g_cm3       numeric not null,
  cost_per_g_cents    numeric(10, 4) not null check (cost_per_g_cents >= 0),
  in_stock            boolean not null default false,
  ams_compatible      boolean not null default true,
  needs_drying        boolean not null default false,
  abrasive            boolean not null default false,
  filament_profile_id uuid references slicer_profiles (id),
  display_order       int not null default 0,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (brand_line, color_name)
);

create table printer_materials (
  id          uuid primary key default gen_random_uuid(),
  printer_id  uuid not null references printers (id) on delete cascade,
  material_id uuid not null references materials (id) on delete cascade,
  slot        text,
  loaded      boolean not null default false,
  created_at  timestamptz not null default now(),
  unique (printer_id, material_id)
);

-- ------------------------------------------------------------------ 3. uploads and analysis
create table uploads (
  id                    uuid primary key default gen_random_uuid(),
  customer_id           uuid not null references customers (id),
  storage_path          text not null unique,  -- uploads/{customer_id}/{upload_id}/original.ext
  original_filename     text not null,
  file_type             text not null check (file_type in ('stl', '3mf', 'obj')),
  size_bytes            bigint not null check (size_bytes > 0),
  sha256                text,
  triangle_count        int,
  original_units_guess  text check (original_units_guess in ('mm', 'inch', 'um')),
  scale_applied         numeric not null default 1 check (scale_applied in (1, 25.4, 0.001)),
  bbox_mm               numeric[] check (bbox_mm is null or array_length(bbox_mm, 1) = 3),
  volume_mm3            numeric,
  body_count            int,
  has_embedded_settings boolean not null default false,
  status                upload_status not null default 'uploaded',
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index on uploads (customer_id);

-- Immutable: a spec change creates a new row.
create table spec_selections (
  id                        uuid primary key default gen_random_uuid(),
  upload_id                 uuid not null references uploads (id) on delete cascade,
  material_id               uuid not null references materials (id),
  layer_preset              text not null check (layer_preset in ('economy', 'draft_024', 'standard_020', 'fine_012')),
  infill_pct                int not null check (infill_pct between 0 and 100),
  wall_count                int not null check (wall_count between 1 and 20),
  supports                  support_mode not null default 'auto',
  orientation               orientation_mode not null default 'as_uploaded',
  quantity                  int not null default 1 check (quantity >= 1),
  clean_supports            boolean not null default false,  -- not offered until KNOWN_BUGS KB-1 is fixed
  multi_color               boolean not null default false,
  use_embedded_3mf_settings boolean not null default false,
  is_economy_default        boolean not null default false,
  spec_hash                 text not null,
  created_at                timestamptz not null default now(),
  unique (upload_id, spec_hash)
);

create table filter_results (
  id             uuid primary key default gen_random_uuid(),
  upload_id      uuid not null references uploads (id) on delete cascade,
  outcome        filter_outcome not null,
  filter_version text not null,
  scale_applied  numeric not null default 1,
  metrics        jsonb not null default '{}',
  ran_at         timestamptz not null default now(),
  duration_ms    int
);
create index on filter_results (upload_id);

create table filter_findings (
  id                  uuid primary key default gen_random_uuid(),
  filter_result_id    uuid not null references filter_results (id) on delete cascade,
  code                text not null,
  severity            finding_severity not null,
  message             text not null,
  details             jsonb not null default '{}',
  requires_acceptance boolean not null default false
);
create index on filter_findings (filter_result_id);

create table finding_acceptances (
  id                uuid primary key default gen_random_uuid(),
  filter_finding_id uuid not null references filter_findings (id) on delete cascade,
  customer_id       uuid not null references customers (id),
  accepted_at       timestamptz not null default now(),
  ip                inet,
  user_agent        text,
  unique (filter_finding_id, customer_id)
);

create table slice_results (
  id                uuid primary key default gen_random_uuid(),
  upload_id         uuid not null references uploads (id) on delete cascade,
  spec_selection_id uuid not null references spec_selections (id) on delete cascade,
  printer_model     text not null,
  profile_ids       uuid[] not null default '{}',
  slicer            text not null default 'bambu_studio',
  slicer_version    text,
  status            slice_status not null default 'queued',
  grams_total       numeric,
  grams_model       numeric,
  grams_support     numeric,
  print_time_s      int,
  max_per_plate     int,
  bbox_mm           numeric[] check (bbox_mm is null or array_length(bbox_mm, 1) = 3),
  settings_used     jsonb not null default '{}',
  slicer_warnings   jsonb not null default '[]',
  sliced_3mf_path   text,  -- hidden from customers (column grants in the RLS migration)
  error             text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  -- KNOWN_BUGS KB-4: a "successful" slice with 0 g or 0 s is a slicer failure, never a free quote.
  constraint slice_succeeded_has_numbers check (
    status <> 'succeeded' or (grams_total > 0 and print_time_s > 0))
);
create index on slice_results (upload_id);
create index on slice_results (spec_selection_id);

-- ------------------------------------------------------------------ 4. quotes, orders, money
create table terms_versions (
  id           uuid primary key default gen_random_uuid(),
  version      text not null unique,
  body_md      text not null,
  effective_at timestamptz not null default now()
);

create table quotes (
  id                       uuid primary key default gen_random_uuid(),
  customer_id              uuid not null references customers (id),
  upload_id                uuid not null references uploads (id),
  spec_selection_id        uuid not null references spec_selections (id),
  slice_result_id          uuid not null references slice_results (id),
  line_items               jsonb not null default '[]',
  subtotal_cents           bigint not null check (subtotal_cents >= 0),
  minimum_adjustment_cents bigint not null default 0 check (minimum_adjustment_cents >= 0),
  tax_cents                bigint check (tax_cents >= 0),
  shipping_cents           bigint not null default 0 check (shipping_cents >= 0),
  total_cents              bigint not null check (total_cents >= 0),
  rates_snapshot           jsonb not null,  -- frozen copy of every rate used
  config_version           int,
  expires_at               timestamptz not null,
  status                   quote_status not null default 'active',
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);
create index on quotes (customer_id);

create sequence order_number_seq start 1001;

create table orders (
  id                  uuid primary key default gen_random_uuid(),
  order_number        text not null unique default ('UPD-' || nextval('order_number_seq')),
  customer_id         uuid not null references customers (id),
  quote_id            uuid not null unique references quotes (id),
  status              order_status not null default 'awaiting_payment',
  fulfillment         fulfillment_method not null default 'pickup',
  pickup_location_id  uuid references locations (id),
  ship_to             jsonb,
  needs_review_reason text[] not null default '{}',
  terms_version       text not null references terms_versions (version),
  terms_accepted_at   timestamptz not null,
  refused_reason      text,
  status_changed_at   timestamptz not null default now(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index on orders (customer_id);
create index on orders (status);

create table order_status_history (
  id          uuid primary key default gen_random_uuid(),
  order_id    uuid not null references orders (id) on delete cascade,
  from_status order_status,
  to_status   order_status not null,
  actor_id    uuid,
  actor_kind  actor_kind not null,
  note        text,
  created_at  timestamptz not null default clock_timestamp()  -- orders several changes in one transaction
);
create index on order_status_history (order_id);

create table payments (
  id                         uuid primary key default gen_random_uuid(),
  order_id                   uuid not null references orders (id),
  stripe_checkout_session_id text unique,
  stripe_payment_intent_id   text,
  amount_cents               bigint not null check (amount_cents >= 0),
  tax_cents                  bigint not null default 0,
  currency                   text not null default 'usd',
  status                     payment_status not null default 'pending',
  refunded_cents             bigint not null default 0 check (refunded_cents >= 0),
  raw_event_ids              text[] not null default '{}',
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now()
);
create index on payments (order_id);

create table stripe_events (
  id           uuid primary key default gen_random_uuid(),
  event_id     text not null unique,
  type         text not null,
  payload      jsonb not null,
  processed_at timestamptz,
  created_at   timestamptz not null default now()
);

-- ------------------------------------------------------------------ 5. production
create table print_jobs (
  id               uuid primary key default gen_random_uuid(),
  order_id         uuid not null references orders (id),
  printer_id       uuid references printers (id),
  slice_result_id  uuid not null references slice_results (id),
  status           print_job_status not null default 'queued',
  attempt          int not null default 1 check (attempt >= 1),
  failure_reason   text,
  failure_category text check (failure_category in ('printer', 'material', 'file', 'operator')),
  started_at       timestamptz,
  finished_at      timestamptz,
  actual_grams     numeric,
  control_ref      text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (order_id, attempt)
);

-- ------------------------------------------------------------------ 6. shipping (used post-POC)
create table boxes (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  inner_dims_mm numeric[] not null check (array_length(inner_dims_mm, 1) = 3),
  tare_grams    numeric not null default 0,
  padding_mm    numeric not null default 0,
  cost_cents    bigint not null default 0,
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);

create table shipments (
  id               uuid primary key default gen_random_uuid(),
  order_id         uuid not null references orders (id),
  box_id           uuid references boxes (id),
  weight_grams     numeric,
  dims_mm          numeric[],
  carrier          text,
  service          text,
  rate_cents       bigint,
  label_cost_cents bigint,
  tracking_number  text,
  label_url        text,
  provider         text check (provider in ('shippo', 'easypost')),
  provider_ids     jsonb not null default '{}',
  status           text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- ------------------------------------------------------------------ 7. config, worker, audit
-- Versioned key/value. Never updated in place: insert a new row (a trigger bumps the version
-- and retires the old row).
create table config (
  id          uuid primary key default gen_random_uuid(),
  key         text not null,
  value       jsonb not null,
  version     int not null default 1,
  is_public   boolean not null default false,  -- readable by anyone through public_config()
  valid_from  timestamptz not null default now(),
  is_current  boolean not null default true,
  updated_by  uuid,
  created_at  timestamptz not null default now(),
  unique (key, version)
);
create unique index config_one_current_per_key on config (key) where is_current;

create table worker_tasks (
  id                uuid primary key default gen_random_uuid(),
  kind              task_kind not null,
  upload_id         uuid not null references uploads (id) on delete cascade,
  spec_selection_id uuid references spec_selections (id) on delete cascade,
  status            task_status not null default 'pending',
  priority          int not null default 0,
  attempts          int not null default 0,
  max_attempts      int not null default 3,
  claimed_by        text,
  claimed_at        timestamptz,
  finished_at       timestamptz,
  last_error        text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index worker_tasks_claimable on worker_tasks (status, priority desc, created_at);

create table worker_heartbeats (
  worker_id      text primary key,
  hostname       text,
  version        text,
  slicer_version text,
  last_seen_at   timestamptz not null default now(),
  status         jsonb not null default '{}'
);

create table audit_log (
  id          uuid primary key default gen_random_uuid(),
  actor_id    uuid,
  actor_kind  actor_kind not null,
  action      text not null,
  entity_type text not null,
  entity_id   uuid,
  before      jsonb,
  after       jsonb,
  at          timestamptz not null default clock_timestamp()
);
create index on audit_log (entity_type, entity_id);

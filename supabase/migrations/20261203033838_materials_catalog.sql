-- Materials catalog (owner-approved 2026-12-03): retire instead of delete, verify new materials
-- with a test slice before customers see them, and a list of the Bambu filament profiles the
-- worker can actually use (published by the worker; feeds the admin "Add material" dropdown).

-- ------------------------------------------------------------------ materials
alter table materials
  add column retired     boolean not null default false,  -- no longer offered; kept for order history
  add column verified_at timestamptz,                     -- last successful test slice with its profile
  add column verify_error text;                           -- why the last test slice failed

-- Materials that exist today have been sliced successfully many times.
update materials set verified_at = now() where verified_at is null;

-- Customers see only materials that are in stock, not retired and verified.
drop policy public_in_stock on materials;
create policy public_in_stock on materials for select to anon, authenticated
  using (in_stock and not retired and verified_at is not null);

-- ------------------------------------------------------------------ available filament profiles
create table filament_profiles_available (
  id             uuid primary key default gen_random_uuid(),
  printer_model  text not null,
  slicer         text not null default 'bambu_studio',
  slicer_version text,
  name           text not null,   -- exact Bambu profile name
  filament_type  text,            -- PLA, PETG, ABS, TPU, PLA-CF, ...
  vendor         text,
  density_g_cm3  numeric,
  cost_per_kg    numeric,         -- Bambu's list price in the profile (a hint for the admin form)
  is_support     boolean not null default false,
  seen_at        timestamptz not null default now(),
  unique (printer_model, slicer, name)
);
alter table filament_profiles_available enable row level security;
-- Supabase grants new tables to anon/authenticated by default: take that back, allow admin reads only.
revoke all on filament_profiles_available from anon, authenticated;
grant select on filament_profiles_available to authenticated;
create policy admin_all on filament_profiles_available for all to authenticated
  using ((select is_admin())) with check ((select is_admin()));

-- ------------------------------------------------------------------ verify-material worker job
alter type task_kind add value if not exists 'verify_material';

alter table worker_tasks
  alter column upload_id drop not null,
  add column material_id uuid references materials (id) on delete cascade;
alter table worker_tasks add constraint worker_task_target check (
  (kind::text = 'verify_material' and material_id is not null)
  or (kind::text <> 'verify_material' and upload_id is not null));
create index on worker_tasks (material_id);

-- POC seed (SCHEMA.md §11). Safe to re-run: every insert skips rows that already exist.
-- No street address or personal contact details here: the owner enters those at runtime.

-- Location: home shop pickup point (address filled in later through the admin UI).
insert into locations (name, city, state, is_pickup_point, operator)
select 'Home shop', 'Salt Lake City', 'UT', true, 'owner'
where not exists (select 1 from locations where name = 'Home shop');

-- Printer: Bambu Lab X2D (specs from spike/FINDINGS.md).
insert into printers (name, model, location_id, build_volume_single_mm, build_volume_dual_mm, nozzle_count,
                      nozzle_diameter_mm, nozzle_material, has_ams, capabilities)
select 'X2D #1', 'X2D', (select id from locations where name = 'Home shop'),
       '{256,256,261}', '{235.5,256,256}', 2, 0.4, 'hardened_steel', true,
       '{"enclosure": true, "heated_chamber": true, "second_extruder": "bowden"}'
where not exists (select 1 from printers where name = 'X2D #1');

-- Slicer profiles: exact Bambu Studio 2.9.2.62 system profile names (Phase 0).
-- "economy" = the coarsest Bambu preset at its own defaults until the owner defines it otherwise.
insert into slicer_profiles (printer_model, kind, name, slicer_version, preset_key, overrides)
values
  ('X2D', 'machine',  'Bambu Lab X2D 0.4 nozzle',            '2.9.2.62', null,           '{}'),
  ('X2D', 'process',  '0.24mm Standard @BBL X2D',            '2.9.2.62', 'economy',      '{}'),
  ('X2D', 'process',  '0.24mm Standard @BBL X2D',            '2.9.2.62', 'draft_024',    '{}'),
  ('X2D', 'process',  '0.20mm Standard @BBL X2D',            '2.9.2.62', 'standard_020', '{}'),
  ('X2D', 'process',  '0.12mm High Quality @BBL X2D',        '2.9.2.62', 'fine_012',     '{}'),
  ('X2D', 'filament', 'Bambu PLA Basic @BBL X2D 0.4 nozzle', '2.9.2.62', null,           '{}')
on conflict do nothing;

-- Materials (DECISIONS #19). cost_per_g_cents 2.0 = $0.020/g (PLAN.md §4 estimate: owner to confirm).
-- Density from the Bambu filament profile.
insert into materials (type, brand_line, color_name, color_hex, density_g_cm3, cost_per_g_cents, in_stock,
                       ams_compatible, filament_profile_id, display_order, verified_at)
select 'PLA', 'Bambu PLA Basic', c.name, c.hex, 1.26, 2.0, true, true,
       (select id from slicer_profiles where kind = 'filament' and name = 'Bambu PLA Basic @BBL X2D 0.4 nozzle'),
       c.ord, now()  -- proven in Phase 0-5 slicing; new materials are verified by a worker test slice
from (values ('Black', '#000000', 1), ('White', '#FFFFFF', 2)) as c(name, hex, ord)
on conflict (brand_line, color_name) do nothing;

-- Config (PLAN.md §4 starting estimates; filter.* = worker/intake FilterConfig defaults).
-- Inserted only when the key has no current value, so re-running never creates new versions.
insert into config (key, value, is_public)
select v.key, v.value::jsonb, v.is_public
from (values
  ('markup',                        '1.20',    false),
  ('waste_factor',                  '0.10',    false),
  ('printer_purchase_price_cents',  '180000',  false),  -- placeholder: enter the real price
  ('printer_lifetime_hours',        '5000',    false),
  ('power_kw',                      '0.35',    false),  -- placeholder: measure with a plug meter
  ('electricity_per_kwh_cents',     '11',      false),
  ('maintenance_per_hour_cents',    '15',      false),
  ('failure_rate',                  '0.10',    false),
  ('handling_fee_cents',            '500',     true),
  ('order_minimum_cents',           '1000',    true),
  ('quote_ttl_days',                '7',       true),
  ('worker.offline_after_s',        '60',      false),
  ('printer.bed_type',              '"Textured PEI Plate"', false),  -- the plate jobs are sliced for (PETG/ABS refuse Cool Plate)
  ('filter.allowed_types',          '["stl", "3mf", "obj"]', true),
  ('filter.max_file_mb',            '100',     true),
  ('filter.max_triangles',          '2000000', true),
  ('filter.build_volume_mm',        '[256, 256, 261]', true),
  ('filter.inch_max_dim_mm',        '10',      false),
  ('filter.micrometer_min_dim_mm',  '1000',    false),
  ('filter.min_wall_mm',            '0.8',     false),
  ('filter.thin_wall_fraction',     '0.02',    false),
  ('filter.overhang_angle_deg',     '45',      false),
  ('filter.overhang_area_mm2',      '200',     false),
  ('filter.min_base_contact_mm2',   '25',      false),
  ('filter.max_height_to_base',     '8',       false)
) as v(key, value, is_public)
where not exists (select 1 from config c where c.key = v.key and c.is_current);

insert into terms_versions (version, body_md)
values ('0.1', '# Terms of service (placeholder)

**Draft for development only. Not reviewed. Do not use for real sales.**

- You confirm you have the right to print the files you upload.
- Prices come from an automatic slice of your file with the settings shown on your quote.
- Warnings you accepted (for example thin walls or unit rescaling) are your responsibility; we do not refund prints that fail because of a problem with the file.
- Failures caused by our printer, material or operator are reprinted at our cost.
- Orders are picked up in Salt Lake City, UT.')
on conflict (version) do nothing;

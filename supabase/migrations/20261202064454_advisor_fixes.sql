-- Fixes from the Supabase security/performance advisors on the first deploy.

-- ------------------------------------------------------------------ pin search_path (lint 0011)
alter function request_role() set search_path = public;
alter function is_service() set search_path = public;
alter function is_admin() set search_path = public;
alter function set_updated_at() set search_path = public;
alter function forbid_change() set search_path = public;
alter function config_guard_update() set search_path = public;
alter function order_transition_allowed(order_status, order_status) set search_path = public;
alter function orders_guard() set search_path = public;

-- current_customer_id() doesn't need definer rights: a signed-in user can read their own customers
-- row through RLS. (public_config, pickup_locations, worker_online and transition_order stay
-- security definer on purpose: they are the narrow public doors, and transition_order checks the
-- caller itself.)
alter function current_customer_id() security invoker;

-- ------------------------------------------------------------------ evaluate auth helpers once per query (lint 0003)
-- Wrapping in (select ...) lets Postgres run the function once per statement instead of per row.
do $$
declare t text;
begin
  foreach t in array array['customers', 'admin_notes', 'locations', 'printers', 'slicer_profiles', 'materials',
                           'printer_materials', 'uploads', 'spec_selections', 'filter_results',
                           'filter_findings', 'finding_acceptances', 'slice_results', 'quotes', 'orders',
                           'order_status_history', 'payments', 'print_jobs', 'boxes', 'shipments',
                           'config', 'worker_tasks', 'worker_heartbeats', 'audit_log', 'terms_versions']
  loop
    execute format('drop policy admin_all on %I', t);
    execute format('create policy admin_all on %I for all to authenticated using ((select is_admin())) with check ((select is_admin()))', t);
  end loop;
end $$;

drop policy owner_select on customers;
drop policy owner_update on customers;
create policy owner_select on customers for select to authenticated
  using (auth_user_id = (select auth.uid()));
create policy owner_update on customers for update to authenticated
  using (auth_user_id = (select auth.uid())) with check (auth_user_id = (select auth.uid()));

drop policy owner_select on uploads;
create policy owner_select on uploads for select to authenticated
  using (customer_id = (select current_customer_id()));

drop policy owner_select on spec_selections;
drop policy owner_insert on spec_selections;
create policy owner_select on spec_selections for select to authenticated
  using (exists (select 1 from uploads u where u.id = upload_id and u.customer_id = (select current_customer_id())));
create policy owner_insert on spec_selections for insert to authenticated
  with check (exists (select 1 from uploads u where u.id = upload_id and u.customer_id = (select current_customer_id()))
              and clean_supports = false and multi_color = false);  -- KNOWN_BUGS KB-1

drop policy owner_select on filter_results;
create policy owner_select on filter_results for select to authenticated
  using (exists (select 1 from uploads u where u.id = upload_id and u.customer_id = (select current_customer_id())));

drop policy owner_select on filter_findings;
create policy owner_select on filter_findings for select to authenticated
  using (exists (select 1 from filter_results r join uploads u on u.id = r.upload_id
                  where r.id = filter_result_id and u.customer_id = (select current_customer_id())));

drop policy owner_select on finding_acceptances;
drop policy owner_insert on finding_acceptances;
create policy owner_select on finding_acceptances for select to authenticated
  using (customer_id = (select current_customer_id()));
create policy owner_insert on finding_acceptances for insert to authenticated
  with check (customer_id = (select current_customer_id())
              and exists (select 1 from filter_findings f
                            join filter_results r on r.id = f.filter_result_id
                            join uploads u on u.id = r.upload_id
                           where f.id = filter_finding_id and f.requires_acceptance
                             and u.customer_id = (select current_customer_id())));

drop policy owner_select on slice_results;
create policy owner_select on slice_results for select to authenticated
  using (exists (select 1 from uploads u where u.id = upload_id and u.customer_id = (select current_customer_id())));

drop policy owner_select on quotes;
drop policy owner_select on orders;
drop policy owner_select on order_status_history;
drop policy owner_select on payments;
drop policy owner_select on shipments;
create policy owner_select on quotes for select to authenticated
  using (customer_id = (select current_customer_id()));
create policy owner_select on orders for select to authenticated
  using (customer_id = (select current_customer_id()));
create policy owner_select on order_status_history for select to authenticated
  using (exists (select 1 from orders o where o.id = order_id and o.customer_id = (select current_customer_id())));
create policy owner_select on payments for select to authenticated
  using (exists (select 1 from orders o where o.id = order_id and o.customer_id = (select current_customer_id())));
create policy owner_select on shipments for select to authenticated
  using (exists (select 1 from orders o where o.id = order_id and o.customer_id = (select current_customer_id())));

drop policy uploads_owner_select on storage.objects;
drop policy admin_select on storage.objects;
create policy uploads_owner_select on storage.objects for select to authenticated
  using (bucket_id = 'uploads' and (storage.foldername(name))[1] = (select current_customer_id())::text);
create policy admin_select on storage.objects for select to authenticated
  using (bucket_id in ('uploads', 'sliced') and (select is_admin()));

-- ------------------------------------------------------------------ index foreign keys (lint 0001)
create index on admin_notes (author_id);
create index on finding_acceptances (customer_id);
create index on materials (filament_profile_id);
create index on orders (pickup_location_id);
create index on orders (terms_version);
create index on print_jobs (printer_id);
create index on print_jobs (slice_result_id);
create index on printer_materials (material_id);
create index on printers (location_id);
create index on quotes (slice_result_id);
create index on quotes (spec_selection_id);
create index on quotes (upload_id);
create index on shipments (box_id);
create index on shipments (order_id);
create index on spec_selections (material_id);
create index on worker_tasks (spec_selection_id);
create index on worker_tasks (upload_id);

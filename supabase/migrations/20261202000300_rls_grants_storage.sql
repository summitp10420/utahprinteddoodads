-- Row level security on every table, tightened table/column grants, function grants, storage.
-- "Owner" = the row's customer is current_customer_id(). "Admin" = is_admin().
-- The service role bypasses RLS (worker, server routes).

-- ------------------------------------------------------------------ RLS on, everywhere
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public'
  loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- ------------------------------------------------------------------ table grants
-- Supabase grants everything to anon/authenticated by default and relies on RLS. Grant only what
-- the policies below can use, as a second layer.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

grant select on materials, terms_versions to anon;

grant select on customers, materials, uploads, spec_selections, filter_results, filter_findings,
                finding_acceptances, quotes, orders, order_status_history, payments, shipments,
                terms_versions,
                -- admin-only through RLS:
                admin_notes, locations, printers, slicer_profiles, printer_materials, print_jobs, boxes,
                config, worker_tasks, worker_heartbeats, audit_log
  to authenticated;
grant insert on spec_selections, finding_acceptances,
                admin_notes, locations, printers, slicer_profiles, materials, printer_materials,
                print_jobs, boxes, shipments, config, terms_versions
  to authenticated;
grant update on locations, printers, slicer_profiles, materials, printer_materials, print_jobs,
                boxes, shipments, orders, uploads, quotes
  to authenticated;
grant delete on admin_notes, printer_materials, boxes to authenticated;

-- Customers may change only their name and phone.
grant update (name, phone) on customers to authenticated;

-- Customers never see where the sliced file is stored.
grant select (id, upload_id, spec_selection_id, printer_model, profile_ids, slicer, slicer_version,
              status, grams_total, grams_model, grams_support, print_time_s, max_per_plate, bbox_mm,
              settings_used, slicer_warnings, error, created_at, updated_at)
  on slice_results to authenticated;

-- stripe_events: no grants, no policies (service role only).

-- ------------------------------------------------------------------ function grants
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function request_role(), is_service(), is_admin(), current_customer_id()
  to anon, authenticated;
grant execute on function public_config(), pickup_locations(), worker_online() to anon, authenticated;
grant execute on function transition_order(uuid, order_status, text, actor_kind) to authenticated;
grant execute on function claim_worker_task(text, task_kind[]),
                          finish_worker_task(uuid, text, boolean, text),
                          config_value(text)
  to service_role;

-- ------------------------------------------------------------------ policies
-- Admin: everything on every table (subject to the grants above).
do $$
declare t text;
begin
  foreach t in array array['customers', 'admin_notes', 'locations', 'printers', 'slicer_profiles', 'materials',
                           'printer_materials', 'uploads', 'spec_selections', 'filter_results',
                           'filter_findings', 'finding_acceptances', 'slice_results', 'quotes', 'orders',
                           'order_status_history', 'payments', 'print_jobs', 'boxes', 'shipments',
                           'config', 'worker_tasks', 'worker_heartbeats', 'audit_log', 'terms_versions']
  loop
    execute format('create policy admin_all on %I for all to authenticated using (is_admin()) with check (is_admin())', t);
  end loop;
end $$;

-- Public catalog
create policy public_in_stock on materials for select to anon, authenticated using (in_stock);
create policy public_read on terms_versions for select to anon, authenticated using (true);

-- Own customer row
create policy owner_select on customers for select to authenticated
  using (auth_user_id = auth.uid());
create policy owner_update on customers for update to authenticated
  using (auth_user_id = auth.uid()) with check (auth_user_id = auth.uid());

-- Uploads (inserted by the server route that issues the signed upload URL)
create policy owner_select on uploads for select to authenticated
  using (customer_id = current_customer_id());

create policy owner_select on spec_selections for select to authenticated
  using (exists (select 1 from uploads u where u.id = upload_id and u.customer_id = current_customer_id()));
create policy owner_insert on spec_selections for insert to authenticated
  with check (exists (select 1 from uploads u where u.id = upload_id and u.customer_id = current_customer_id())
              and clean_supports = false and multi_color = false);  -- KNOWN_BUGS KB-1

create policy owner_select on filter_results for select to authenticated
  using (exists (select 1 from uploads u where u.id = upload_id and u.customer_id = current_customer_id()));

create policy owner_select on filter_findings for select to authenticated
  using (exists (select 1 from filter_results r join uploads u on u.id = r.upload_id
                  where r.id = filter_result_id and u.customer_id = current_customer_id()));

create policy owner_select on finding_acceptances for select to authenticated
  using (customer_id = current_customer_id());
create policy owner_insert on finding_acceptances for insert to authenticated
  with check (customer_id = current_customer_id()
              and exists (select 1 from filter_findings f
                            join filter_results r on r.id = f.filter_result_id
                            join uploads u on u.id = r.upload_id
                           where f.id = filter_finding_id and f.requires_acceptance
                             and u.customer_id = current_customer_id()));

create policy owner_select on slice_results for select to authenticated
  using (exists (select 1 from uploads u where u.id = upload_id and u.customer_id = current_customer_id()));

-- Money and orders: read-only for customers
create policy owner_select on quotes for select to authenticated
  using (customer_id = current_customer_id());
create policy owner_select on orders for select to authenticated
  using (customer_id = current_customer_id());
create policy owner_select on order_status_history for select to authenticated
  using (exists (select 1 from orders o where o.id = order_id and o.customer_id = current_customer_id()));
create policy owner_select on payments for select to authenticated
  using (exists (select 1 from orders o where o.id = order_id and o.customer_id = current_customer_id()));
create policy owner_select on shipments for select to authenticated
  using (exists (select 1 from orders o where o.id = order_id and o.customer_id = current_customer_id()));

-- audit_log: admin_all above covers select; the append-only trigger blocks update/delete and
-- authenticated has no insert grant.

-- ------------------------------------------------------------------ storage
insert into storage.buckets (id, name, public, file_size_limit)
values ('uploads', 'uploads', false, 104857600),  -- 100 MB, DECISIONS #18
       ('sliced', 'sliced', false, null)
on conflict (id) do nothing;

-- Customers may read only their own uploads/{customer_id}/... objects. All writes go through
-- signed upload URLs (server route) or the service role (worker). Customers never see sliced/.
create policy uploads_owner_select on storage.objects for select to authenticated
  using (bucket_id = 'uploads' and (storage.foldername(name))[1] = current_customer_id()::text);
create policy admin_select on storage.objects for select to authenticated
  using (bucket_id in ('uploads', 'sliced') and is_admin());

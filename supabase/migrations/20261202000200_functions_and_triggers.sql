-- Functions and triggers. Security-definer functions pin search_path.

-- ------------------------------------------------------------------ identity helpers

-- Role claim of the current request: 'anon' / 'authenticated' / 'service_role', or null for a
-- direct database connection (migrations, seed, SQL editor), which has no JWT.
create or replace function request_role() returns text
language sql stable as $$
  select nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
$$;

-- Server-side callers: the service role (web server routes, desktop worker) or a direct connection.
create or replace function is_service() returns boolean
language sql stable as $$
  select request_role() is null or request_role() = 'service_role'
$$;

create or replace function is_admin() returns boolean
language sql stable as $$
  select coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin'
$$;

create or replace function current_customer_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from customers where auth_user_id = auth.uid()
$$;

-- ------------------------------------------------------------------ generic triggers

create or replace function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['customers', 'locations', 'printers', 'slicer_profiles', 'materials', 'uploads',
                           'slice_results', 'quotes', 'orders', 'payments', 'print_jobs', 'shipments',
                           'worker_tasks']
  loop
    execute format('create trigger set_updated_at before update on %I for each row execute function set_updated_at()', t);
  end loop;
end $$;

create or replace function forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception '% rows are immutable (%)', tg_table_name, tg_op using errcode = 'P0001';
end $$;

create trigger spec_selections_immutable before update on spec_selections
  for each row execute function forbid_change();
create trigger finding_acceptances_immutable before update on finding_acceptances
  for each row execute function forbid_change();
create trigger audit_log_append_only before update or delete on audit_log
  for each row execute function forbid_change();

-- ------------------------------------------------------------------ customers from auth users

-- Every Supabase auth user (anonymous at first) gets a customers row.
create or replace function handle_auth_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into customers (auth_user_id, email, is_anonymous)
    values (new.id, lower(new.email), coalesce(new.is_anonymous, new.email is null))
    on conflict (auth_user_id) do nothing;
  else
    update customers
       set email = lower(new.email),
           is_anonymous = coalesce(new.is_anonymous, new.email is null)
     where auth_user_id = new.id;
  end if;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_auth_user();
create trigger on_auth_user_updated after update of email, is_anonymous on auth.users
  for each row execute function handle_auth_user();

-- ------------------------------------------------------------------ config versioning

create or replace function config_new_version() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('config:' || new.key));
  select coalesce(max(version), 0) + 1 into new.version from config where key = new.key;
  update config set is_current = false where key = new.key and is_current;
  new.is_current := true;
  new.valid_from := now();
  new.updated_by := coalesce(new.updated_by, auth.uid());
  return new;
end $$;

create trigger config_versioning before insert on config
  for each row execute function config_new_version();

-- Only retiring a row (is_current true -> false) is allowed; values never change in place.
create or replace function config_guard_update() returns trigger
language plpgsql as $$
begin
  if (new.key, new.value, new.version, new.is_public, new.valid_from, new.updated_by)
     is distinct from (old.key, old.value, old.version, old.is_public, old.valid_from, old.updated_by)
     or (old.is_current = false and new.is_current = true) then
    raise exception 'config rows are immutable: insert a new row for key % instead', old.key using errcode = 'P0001';
  end if;
  return new;
end $$;

create trigger config_immutable before update on config
  for each row execute function config_guard_update();

-- Current value of one key (server side and other functions).
create or replace function config_value(p_key text) returns jsonb
language sql stable security definer set search_path = public as $$
  select value from config where key = p_key and is_current
$$;

-- Safe subset for the browser (replaces SCHEMA's public_config view; a function avoids a
-- security-definer view).
create or replace function public_config() returns table (key text, value jsonb)
language sql stable security definer set search_path = public as $$
  select key, value from config where is_current and is_public order by key
$$;

create or replace function pickup_locations() returns table (id uuid, name text, city text, state char(2))
language sql stable security definer set search_path = public as $$
  select id, name, city, state from locations where is_pickup_point order by name
$$;

-- ------------------------------------------------------------------ worker

-- The web app shows "down for maintenance" when this is false (DECISIONS #2).
create or replace function worker_online() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from worker_heartbeats
     where last_seen_at > now() - make_interval(secs => coalesce((config_value('worker.offline_after_s'))::int, 60))
  )
$$;

-- Claim the next task (highest priority, oldest first). Claims older than 10 minutes are
-- reclaimed; tasks that have used all their attempts are failed.
create or replace function claim_worker_task(p_worker_id text, p_kinds task_kind[] default null)
returns setof worker_tasks
language plpgsql security definer set search_path = public as $$
begin
  update worker_tasks
     set status = 'failed', finished_at = now(),
         last_error = coalesce(last_error || ' | ', '') || 'claim expired after final attempt'
   where status = 'claimed' and claimed_at < now() - interval '10 minutes' and attempts >= max_attempts;

  return query
  with next as (
    select id from worker_tasks
     where attempts < max_attempts
       and (status = 'pending' or (status = 'claimed' and claimed_at < now() - interval '10 minutes'))
       and (p_kinds is null or kind = any (p_kinds))
     order by priority desc, created_at
     limit 1
     for update skip locked
  )
  update worker_tasks t
     set status = 'claimed', claimed_by = p_worker_id, claimed_at = now(), attempts = t.attempts + 1
    from next
   where t.id = next.id
  returning t.*;
end $$;

-- Mark a claimed task done, or failed (retried while attempts remain).
create or replace function finish_worker_task(p_task_id uuid, p_worker_id text, p_ok boolean,
                                              p_error text default null)
returns worker_tasks
language plpgsql security definer set search_path = public as $$
declare t worker_tasks;
begin
  select * into t from worker_tasks where id = p_task_id for update;
  if not found then
    raise exception 'task % not found', p_task_id using errcode = 'P0002';
  end if;
  if t.status <> 'claimed' or t.claimed_by is distinct from p_worker_id then
    raise exception 'task % is not claimed by %', p_task_id, p_worker_id using errcode = 'P0001';
  end if;
  update worker_tasks
     set status = case when p_ok then 'done'::task_status
                       when attempts >= max_attempts then 'failed'::task_status
                       else 'pending'::task_status end,
         finished_at = case when p_ok or attempts >= max_attempts then now() end,
         claimed_by = case when p_ok or attempts >= max_attempts then claimed_by end,
         claimed_at = case when p_ok or attempts >= max_attempts then claimed_at end,
         last_error = case when p_ok then last_error else p_error end
   where id = p_task_id
  returning * into t;
  return t;
end $$;

-- ------------------------------------------------------------------ order state machine

create or replace function order_transition_allowed(p_from order_status, p_to order_status) returns boolean
language sql immutable as $$
  select (p_from, p_to) in (
    ('awaiting_payment', 'paid'), ('awaiting_payment', 'canceled'), ('awaiting_payment', 'expired'),
    ('paid', 'in_review'), ('paid', 'on_hold'),
    ('in_review', 'approved'), ('in_review', 'on_hold'), ('in_review', 'refused'),
    ('on_hold', 'in_review'), ('on_hold', 'refused'),
    ('approved', 'printing'),
    ('printing', 'printed'), ('printing', 'failed_print'),
    ('failed_print', 'approved'),
    ('printed', 'ready_for_pickup'), ('printed', 'shipped'),
    ('ready_for_pickup', 'completed'), ('shipped', 'completed'),
    ('refused', 'refunded')
  )
$$;

-- The only way to change orders.status (SCHEMA.md §8). Admins, the service role (Stripe webhook,
-- server routes) and direct connections may call it; customers may not.
create or replace function transition_order(p_order_id uuid, p_to order_status, p_note text default null,
                                            p_actor_kind actor_kind default 'system')
returns orders
language plpgsql security definer set search_path = public as $$
declare
  o orders;
  prev order_status;
  kind actor_kind;
begin
  if is_admin() then
    kind := 'admin';
  elsif is_service() then
    kind := p_actor_kind;
  else
    raise exception 'not allowed to change order status' using errcode = '42501';
  end if;

  select * into o from orders where id = p_order_id for update;
  if not found then
    raise exception 'order % not found', p_order_id using errcode = 'P0002';
  end if;
  if not order_transition_allowed(o.status, p_to) then
    raise exception 'invalid order transition % -> %', o.status, p_to using errcode = 'P0001';
  end if;
  prev := o.status;

  perform set_config('app.order_transition', 'on', true);
  perform set_config('app.actor_kind', kind::text, true);
  update orders set status = p_to, status_changed_at = now() where id = p_order_id returning * into o;
  perform set_config('app.order_transition', 'off', true);

  insert into order_status_history (order_id, from_status, to_status, actor_id, actor_kind, note)
  values (o.id, prev, p_to, auth.uid(), kind, p_note);
  return o;
end $$;

create or replace function orders_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'awaiting_payment' then
      raise exception 'new orders start as awaiting_payment' using errcode = 'P0001';
    end if;
  elsif new.status is distinct from old.status
        and coalesce(current_setting('app.order_transition', true), '') <> 'on' then
    raise exception 'order status changes must go through transition_order()' using errcode = 'P0001';
  end if;
  return new;
end $$;

create trigger orders_guard before insert or update on orders
  for each row execute function orders_guard();

create or replace function orders_initial_history() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into order_status_history (order_id, from_status, to_status, actor_id, actor_kind, note)
  values (new.id, null, new.status, auth.uid(), 'system', 'order created');
  return new;
end $$;

create trigger orders_initial_history after insert on orders
  for each row execute function orders_initial_history();

-- ------------------------------------------------------------------ audit log

create or replace function audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  kind actor_kind;
begin
  kind := case
    when is_admin() then 'admin'
    when request_role() = 'service_role' then
      coalesce(nullif(current_setting('app.actor_kind', true), '')::actor_kind, 'system')
    when auth.uid() is not null then 'customer'
    else 'system'
  end;
  insert into audit_log (actor_id, actor_kind, action, entity_type, entity_id, before, after)
  values (auth.uid(), kind, lower(tg_op), tg_table_name,
          case when tg_op = 'DELETE' then old.id else new.id end,
          case when tg_op = 'INSERT' then null else to_jsonb(old) end,
          case when tg_op = 'DELETE' then null else to_jsonb(new) end);
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['orders', 'payments', 'config', 'materials', 'print_jobs']
  loop
    execute format('create trigger audit after insert or update or delete on %I for each row execute function audit_row()', t);
  end loop;
end $$;

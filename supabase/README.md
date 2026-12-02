# Supabase

Database schema (SCHEMA.md) as migrations, seed data, and tests.

| Path | What |
|---|---|
| `migrations/…100_enums_and_tables.sql` | types and all tables |
| `migrations/…200_functions_and_triggers.sql` | identity helpers, auth-user → customer, config versioning, worker queue, order state machine, audit log |
| `migrations/…300_rls_grants_storage.sql` | RLS on every table, tightened grants, function grants, storage buckets and policies |
| `seed.sql` | POC data: home shop, X2D, Phase 0 profile names, PLA Basic Black and White, PLAN §4 config, placeholder terms. Idempotent. |
| `tests/` | migration + RLS tests on PGlite |
| `config.jsonc` | Supabase CLI config (anonymous sign-ins on) |

## Tests (no Docker, no cloud project needed)

```powershell
cd supabase
npm install
npm test
```

`tests/harness.mjs` boots **PGlite** (real Postgres 17 compiled to WebAssembly) with a small stand-in for what Supabase provides: the `anon` / `authenticated` / `service_role` roles, `auth.users`, `auth.uid()` / `auth.jwt()`, `storage.buckets` / `storage.objects` / `storage.foldername()`, and Supabase's default grants. Then it applies the migrations and seed. Each test runs its queries the way PostgREST does (`set local role` + `request.jwt.claims`) as an anonymous visitor, two separate customers, the admin, or the service role.

The stand-in is close but not identical to Supabase (KNOWN_BUGS KB-12). Re-run the important checks against the real project once it exists.

## Applying to the cloud project

Once a project exists (needs the owner, see docs/STATUS.md):

```powershell
npx supabase login
npx supabase link --project-ref <ref>
npx supabase db push          # applies migrations/
# seed once, from the SQL editor or: psql "<connection string>" -f supabase/seed.sql
```

Then in the dashboard: **Authentication → Sign In / Providers → allow anonymous sign-ins**, and set the owner's account `app_metadata.role = "admin"`.

## Security model, in short
- RLS is on for every table. Customers read only their own rows (via `current_customer_id()`). They can insert only `spec_selections` (own uploads; no clean supports or multi-color yet) and `finding_acceptances` (own findings), and can update only their own name and phone.
- Customers can't see `slice_results.sliced_3mf_path` (column grants) or anything in the `sliced` bucket.
- `orders.status` changes only through `transition_order()`, which enforces the state machine and writes `order_status_history`. Direct updates are blocked by a trigger, even for admin.
- `config` is versioned: inserting a key retires its old row, and values never change in place. `public_config()` exposes only `is_public` keys.
- `audit_log` is append-only and written by triggers on orders, payments, config, materials and print_jobs.
- Worker functions (`claim_worker_task`, `finish_worker_task`) are executable only by the service role.

# Supabase

Database schema (SCHEMA.md) as migrations, seed data, and tests.

| Path | What |
|---|---|
| `migrations/…064125_enums_and_tables.sql` | types and all tables |
| `migrations/…064207_functions_and_triggers.sql` | identity helpers, auth-user → customer, config versioning, worker queue, order state machine, audit log |
| `migrations/…064229_rls_grants_storage.sql` | RLS on every table, tightened grants, function grants, storage buckets and policies |
| `migrations/…064454_advisor_fixes.sql` | fixes from Supabase's advisors: pinned search_path, `(select …)` policy wrappers, foreign-key indexes |
| `migrations/…033838_materials_catalog.sql` | retired / verified materials, available filament profiles, `verify_material` tasks (2026-12-03) |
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

## Cloud project

**`utahprinteddoodads`**, ref `dbbpixuorkeilsnlrasx`, region us-west-1, Free plan, org McBrier Tools. Created 2026-12-02. All migrations and the seed are applied. Migration file names match the versions recorded in the project, so the CLI sees them as applied.

New migrations: add a file here, run `npm test`, then either apply it with the Supabase connector or `npx supabase login` → `npx supabase link --project-ref dbbpixuorkeilsnlrasx` → `npx supabase db push`.

**Still to do in the dashboard (owner):** Authentication → Sign In / Providers → **allow anonymous sign-ins** (needed by Phase 4). Once the owner has a login, set their `app_metadata.role` to `"admin"`.

**Verified on the real project** (2026-12-02): two throwaway anonymous users plus an admin and anon, queried the way the API does. Each customer sees only their own customer row and uploads, can't read `sliced_3mf_path` or `stripe_events`, can't edit `stripe_customer_id`, insert uploads or claim worker tasks. The admin sees both; anon sees only in-stock materials and the public config. The test data was deleted afterwards. Supabase's remaining security warnings are the intentionally public functions (`public_config`, `pickup_locations`, `worker_online`, `transition_order`) and `stripe_events` having no policies (service role only).

## Security model, in short
- RLS is on for every table. Customers read only their own rows (via `current_customer_id()`). They can insert only `spec_selections` (own uploads; no clean supports or multi-color yet) and `finding_acceptances` (own findings), and can update only their own name and phone.
- Customers can't see `slice_results.sliced_3mf_path` (column grants) or anything in the `sliced` bucket.
- `orders.status` changes only through `transition_order()`, which enforces the state machine and writes `order_status_history`. Direct updates are blocked by a trigger, even for admin.
- `config` is versioned: inserting a key retires its old row, and values never change in place. `public_config()` exposes only `is_public` keys.
- `audit_log` is append-only and written by triggers on orders, payments, config, materials and print_jobs.
- Worker functions (`claim_worker_task`, `finish_worker_task`) are executable only by the service role.

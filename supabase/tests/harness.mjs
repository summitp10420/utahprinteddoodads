// Test harness: a fresh PGlite database with a minimal stand-in for what Supabase provides
// (roles, auth schema, storage schema, default grants), then our migrations and seed.
// Requests are simulated the way PostgREST runs them: SET LOCAL ROLE + request.jwt.claims.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const SUPABASE_STANDIN = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

create schema auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  is_anonymous boolean not null default false,
  raw_app_meta_data jsonb not null default '{}'
);
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select auth.jwt() ->> 'role' $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on all functions in schema auth to anon, authenticated, service_role;

create schema storage;
create table storage.buckets (
  id text primary key, name text not null, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[]
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id), name text not null, owner uuid,
  created_at timestamptz default now()
);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
grant usage on schema storage to anon, authenticated, service_role;
grant all on storage.objects, storage.buckets to anon, authenticated, service_role;
grant execute on all functions in schema storage to anon, authenticated, service_role;

-- Supabase's default privileges: everything in public is granted to the API roles; RLS decides.
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

export function migrationFiles() {
  const dir = join(ROOT, 'migrations');
  return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => join(dir, f));
}

export async function freshDb({ seed = true } = {}) {
  const db = new PGlite();
  await db.exec(SUPABASE_STANDIN);
  for (const file of migrationFiles()) {
    try {
      await db.exec(readFileSync(file, 'utf8'));
    } catch (e) {
      throw new Error(`${file}: ${e.message}`);
    }
  }
  if (seed) await db.exec(readFileSync(join(ROOT, 'seed.sql'), 'utf8'));
  return db;
}

// Who is calling. `claims` mirrors the JWT PostgREST would see.
export const ANON = { role: 'anon', claims: { role: 'anon' } };
export const SERVICE = { role: 'service_role', claims: { role: 'service_role' } };
export const user = (id, appMetadata = {}) => ({
  role: 'authenticated',
  claims: { role: 'authenticated', sub: id, app_metadata: appMetadata },
});
export const admin = (id) => user(id, { role: 'admin' });

// Run fn(q) as `who` inside a transaction; q(sql, params) returns rows. Rolls back on error.
export async function as(db, who, fn) {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(who.claims)]);
    await tx.exec(`set local role ${who.role}`);
    const q = async (sql, params = []) => (await tx.query(sql, params)).rows;
    return fn(q);
  });
}

// Expect `as(...)` to fail; returns the error message.
export async function rejects(promise) {
  try {
    await promise;
  } catch (e) {
    return e.message;
  }
  throw new Error('expected the query to fail, but it succeeded');
}

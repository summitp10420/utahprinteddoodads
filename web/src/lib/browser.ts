"use client";
// Browser Supabase client (publishable key; RLS protects the data) and API helper.
// Every visitor gets an anonymous Supabase session on first load (DECISIONS #15); it's upgraded
// with an email at checkout (Phase 5).
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

export function supabase(): SupabaseClient {
  if (!client) {
    client = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
      { auth: { persistSession: true, autoRefreshToken: true } },
    );
  }
  return client;
}

let pending: Promise<string> | null = null;

/** Access token for the current visitor, signing in anonymously if needed. */
export async function accessToken(): Promise<string> {
  const { data } = await supabase().auth.getSession();
  if (data.session) return data.session.access_token;
  pending ??= supabase().auth.signInAnonymously().then(({ data: d, error }) => {
    pending = null;
    if (error || !d.session) {
      console.error("anonymous sign-in failed:", error?.message);
      throw new Error("We couldn't start your session. Please reload the page and try again in a minute.");
    }
    return d.session.access_token;
  });
  return pending;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T = Record<string, unknown>>(path: string, body: unknown = {}): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await accessToken()}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export async function workerOnline(): Promise<boolean> {
  const { data, error } = await supabase().rpc("worker_online");
  return !error && data === true;
}

export async function publicConfig(): Promise<Record<string, unknown>> {
  const { data } = await supabase().rpc("public_config");
  return Object.fromEntries(((data ?? []) as { key: string; value: unknown }[]).map((r) => [r.key, r.value]));
}

export const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** API call as the signed-in admin (never signs in anonymously). */
export async function adminApi<T = Record<string, unknown>>(path: string, body: unknown = {}): Promise<T> {
  const { data } = await supabase().auth.getSession();
  if (!data.session) throw new ApiError(401, "Not signed in.");
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session.access_token}` },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, out.error ?? `Request failed (${res.status})`);
  return out as T;
}

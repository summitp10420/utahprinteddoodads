// Server-only helpers for route handlers: admin Supabase client (secret key), caller identity,
// ownership checks, config, task queueing. Importing this from client code fails the build.
import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let admin: SupabaseClient | null = null;

export function adminClient(): SupabaseClient {
  if (!admin) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;
    if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SECRET_KEY are not set");
    admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return admin;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function jsonError(e: unknown): Response {
  if (e instanceof HttpError) return Response.json({ error: e.message }, { status: e.status });
  console.error(e);
  return Response.json({ error: "Something went wrong on our side. Please try again." }, { status: 500 });
}

export type Caller = { userId: string; customerId: string; ip: string | null; userAgent: string | null };

/** The signed-in (usually anonymous) visitor, from the `Authorization: Bearer <access token>` header. */
export async function requireCaller(req: Request): Promise<Caller> {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "Not signed in. Reload the page and try again.");
  const db = adminClient();
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, "Your session expired. Reload the page and try again.");
  const { data: c } = await db.from("customers").select("id").eq("auth_user_id", data.user.id).maybeSingle();
  if (!c) throw new HttpError(403, "No customer record for this session.");
  const fwd = req.headers.get("x-forwarded-for");
  return {
    userId: data.user.id,
    customerId: c.id,
    ip: fwd ? fwd.split(",")[0].trim() : null,
    userAgent: req.headers.get("user-agent"),
  };
}

/** An upload that belongs to the caller, or 404 (never reveal other customers' uploads). */
export async function ownUpload(caller: Caller, uploadId: string) {
  const { data } = await adminClient().from("uploads").select("*").eq("id", uploadId).maybeSingle();
  if (!data || data.customer_id !== caller.customerId) throw new HttpError(404, "Upload not found.");
  return data;
}

export async function configRows(): Promise<{ values: Record<string, unknown>; maxVersion: number }> {
  const { data, error } = await adminClient().from("config").select("key, value, version").eq("is_current", true);
  if (error) throw error;
  const values: Record<string, unknown> = {};
  let maxVersion = 0;
  for (const r of data ?? []) {
    values[r.key] = r.value;
    maxVersion = Math.max(maxVersion, r.version);
  }
  return { values, maxVersion };
}

export async function workerOnline(): Promise<boolean> {
  const { data } = await adminClient().rpc("worker_online");
  return data === true;
}

/** Queue a worker task unless the same one is already waiting or running. */
export async function enqueue(kind: "filter" | "slice", uploadId: string, specId: string | null = null, priority = 0) {
  const db = adminClient();
  let q = db.from("worker_tasks").select("id").eq("kind", kind).eq("upload_id", uploadId).in("status", ["pending", "claimed"]);
  q = specId ? q.eq("spec_selection_id", specId) : q.is("spec_selection_id", null);
  const { data } = await q.limit(1);
  if (data && data.length) return;
  const { error } = await db.from("worker_tasks").insert({ kind, upload_id: uploadId, spec_selection_id: specId, priority });
  if (error) throw error;
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    throw new HttpError(400, "Invalid request body.");
  }
}

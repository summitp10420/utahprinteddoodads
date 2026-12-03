// Admin (owner) helpers for server routes.
import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { adminClient, HttpError } from "@/lib/server";

export type AdminCaller = { userId: string; email: string | null; token: string; db: SupabaseClient };

/** The signed-in admin. `db` runs as that user (RLS admin policies, audit log records "admin"). */
export async function requireAdmin(req: Request): Promise<AdminCaller> {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "Not signed in.");
  const { data, error } = await adminClient().auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, "Your session expired. Sign in again.");
  if (data.user.app_metadata?.role !== "admin") throw new HttpError(403, "Admins only.");
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  return { userId: data.user.id, email: data.user.email ?? null, token, db };
}

/** Change an order's status through the state machine, as the admin (history + audit log). */
export async function transition(a: AdminCaller, orderId: string, to: string, note?: string | null) {
  const { error } = await a.db.rpc("transition_order", { p_order_id: orderId, p_to: to, p_note: note ?? null });
  if (error) throw new HttpError(409, error.message);
}

export { ACTIONS, FAILURE_CATEGORIES, type ActionName } from "@/lib/adminActions";

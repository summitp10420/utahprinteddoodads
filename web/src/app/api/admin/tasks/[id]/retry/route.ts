// POST /api/admin/tasks/:id/retry -> put a failed worker task back in the queue (KNOWN_BUGS KB-15).
import { requireAdmin } from "@/lib/admin";
import { adminClient, HttpError, jsonError } from "@/lib/server";

export async function POST(req: Request, ctx: RouteContext<"/api/admin/tasks/[id]/retry">) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    const db = adminClient(); // worker_tasks is service-only for writes
    const { data: t } = await db.from("worker_tasks").select("status, last_error").eq("id", id).maybeSingle();
    if (!t) throw new HttpError(404, "Task not found.");
    if (t.status !== "failed") throw new HttpError(409, `Only failed tasks can be retried (this one is ${t.status}).`);
    const { error } = await db.from("worker_tasks").update({
      status: "pending", attempts: 0, claimed_by: null, claimed_at: null, finished_at: null,
      last_error: `${t.last_error ?? ""} | retried by admin ${new Date().toISOString()}`.slice(0, 2000),
    }).eq("id", id);
    if (error) throw error;
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}

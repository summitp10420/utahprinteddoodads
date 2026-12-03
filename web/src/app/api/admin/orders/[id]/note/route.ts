// POST /api/admin/orders/:id/note {body} -> admin-only note on the order.
import { requireAdmin } from "@/lib/admin";
import { HttpError, jsonError, readJson } from "@/lib/server";

export async function POST(req: Request, ctx: RouteContext<"/api/admin/orders/[id]/note">) {
  try {
    const a = await requireAdmin(req);
    const { id } = await ctx.params;
    const body = String((await readJson(req)).body ?? "").trim().slice(0, 4000);
    if (!body) throw new HttpError(400, "Write something first.");
    const { error } = await a.db.from("admin_notes").insert({ entity_type: "order", entity_id: id, author_id: a.userId, body });
    if (error) throw error;
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}

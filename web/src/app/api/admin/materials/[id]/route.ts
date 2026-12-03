// POST /api/admin/materials/:id {in_stock?, cost_per_g_cents?}
import { requireAdmin } from "@/lib/admin";
import { HttpError, jsonError, readJson } from "@/lib/server";

export async function POST(req: Request, ctx: RouteContext<"/api/admin/materials/[id]">) {
  try {
    const a = await requireAdmin(req);
    const { id } = await ctx.params;
    const body = await readJson(req);
    const fields: Record<string, unknown> = {};
    if (typeof body.in_stock === "boolean") fields.in_stock = body.in_stock;
    if (body.cost_per_g_cents !== undefined) {
      const c = Number(body.cost_per_g_cents);
      if (!(c >= 0 && c <= 100)) throw new HttpError(400, "Cost per gram must be 0–100 cents.");
      fields.cost_per_g_cents = c;
    }
    if (!Object.keys(fields).length) throw new HttpError(400, "Nothing to change.");
    const { data, error } = await a.db.from("materials").update(fields).eq("id", id).select("id").maybeSingle();
    if (error) throw error;
    if (!data) throw new HttpError(404, "Material not found.");
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}

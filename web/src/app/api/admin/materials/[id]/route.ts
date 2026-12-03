// POST /api/admin/materials/:id {in_stock?, retired?, cost_per_g_cents?, color_name?, color_hex?,
// display_order?, abrasive?, needs_drying?, ams_compatible?, reverify?}
// Materials are never deleted (past quotes and orders reference them): retire instead.
import { requireAdmin } from "@/lib/admin";
import { adminClient, HttpError, jsonError, readJson } from "@/lib/server";

export async function POST(req: Request, ctx: RouteContext<"/api/admin/materials/[id]">) {
  try {
    const a = await requireAdmin(req);
    const { id } = await ctx.params;
    const body = await readJson(req);
    const fields: Record<string, unknown> = {};
    for (const k of ["in_stock", "retired", "abrasive", "needs_drying", "ams_compatible"]) {
      if (typeof body[k] === "boolean") fields[k] = body[k];
    }
    if (body.cost_per_g_cents !== undefined) {
      const c = Number(body.cost_per_g_cents);
      if (!(c > 0 && c <= 100)) throw new HttpError(400, "Cost per gram must be between 0 and 100 cents.");
      fields.cost_per_g_cents = c;
    }
    if (body.color_name !== undefined) {
      const n = String(body.color_name).trim().slice(0, 40);
      if (!n) throw new HttpError(400, "Color name can't be empty.");
      fields.color_name = n;
    }
    if (body.color_hex !== undefined) {
      if (!/^#[0-9A-Fa-f]{6}$/.test(String(body.color_hex))) throw new HttpError(400, "Swatch must be a #RRGGBB color.");
      fields.color_hex = String(body.color_hex).toUpperCase();
    }
    if (body.display_order !== undefined) {
      if (!Number.isInteger(Number(body.display_order))) throw new HttpError(400, "Display order must be a whole number.");
      fields.display_order = Number(body.display_order);
    }
    const reverify = body.reverify === true;
    if (reverify) fields.verify_error = null;
    if (!Object.keys(fields).length && !reverify) throw new HttpError(400, "Nothing to change.");

    if (Object.keys(fields).length) {
      const { data, error } = await a.db.from("materials").update(fields).eq("id", id).select("id").maybeSingle();
      if (error) throw error.code === "23505" ? new HttpError(409, "Another material already has that name and color.") : error;
      if (!data) throw new HttpError(404, "Material not found.");
    }
    if (reverify) {
      const { error } = await adminClient().from("worker_tasks").insert({ kind: "verify_material", material_id: id, priority: 5 });
      if (error) throw error;
    }
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}

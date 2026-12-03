// POST /api/uploads/:id/specs {material_id, layer_preset, infill_pct, wall_count, supports,
// orientation, quantity} -> the spec_selections row (existing or new) and a queued re-slice.
import { specHash, parseSpec } from "@/lib/specs";
import { adminClient, enqueue, HttpError, jsonError, ownUpload, readJson, requireCaller } from "@/lib/server";

const SLICEABLE = ["ready_to_slice", "slicing", "sliced", "slice_failed"];

export async function POST(req: Request, ctx: RouteContext<"/api/uploads/[id]/specs">) {
  try {
    const caller = await requireCaller(req);
    const { id } = await ctx.params;
    const upload = await ownUpload(caller, id);
    if (!SLICEABLE.includes(upload.status)) {
      throw new HttpError(409, "This file can't be quoted yet.");
    }
    const [spec, err] = parseSpec(await readJson(req));
    if (!spec) throw new HttpError(400, err);

    const db = adminClient();
    const { data: material } = await db.from("materials").select("id, in_stock, retired, verified_at").eq("id", spec.material_id).maybeSingle();
    if (!material?.in_stock || material.retired || !material.verified_at) throw new HttpError(400, "That material isn't available right now.");

    const hash = specHash(spec);
    let { data: row } = await db.from("spec_selections").select("id").eq("upload_id", id).eq("spec_hash", hash).maybeSingle();
    if (!row) {
      const ins = await db.from("spec_selections")
        .upsert({ upload_id: id, ...spec, spec_hash: hash, is_economy_default: false },
                { onConflict: "upload_id,spec_hash", ignoreDuplicates: true })
        .select("id").maybeSingle();
      if (ins.error) throw ins.error;
      row = ins.data ?? (await db.from("spec_selections").select("id").eq("upload_id", id).eq("spec_hash", hash).single()).data;
    }
    if (!row) throw new Error("spec not saved");
    const { data: done } = await db.from("slice_results").select("id")
      .eq("spec_selection_id", row.id).eq("status", "succeeded").limit(1);
    if (!done?.length) await enqueue("slice", id, row.id, 10);
    return Response.json({ spec_selection_id: row.id });
  } catch (e) {
    return jsonError(e);
  }
}

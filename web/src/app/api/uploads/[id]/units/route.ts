// POST /api/uploads/:id/units {answer: "rescale" | "keep"}: the customer's answer to the
// "were these inches / micrometres?" question. Rescaling is the only change we ever make, and only
// with this explicit consent (CLAUDE.md); it's recorded in uploads.scale_applied. Then re-check the file.
import { adminClient, enqueue, HttpError, jsonError, ownUpload, readJson, requireCaller } from "@/lib/server";

const SCALES: Record<string, number> = { inch: 25.4, um: 0.001 };

export async function POST(req: Request, ctx: RouteContext<"/api/uploads/[id]/units">) {
  try {
    const caller = await requireCaller(req);
    const { id } = await ctx.params;
    const upload = await ownUpload(caller, id);
    const { answer } = await readJson(req);
    if (upload.status !== "awaiting_acceptance" || !(upload.original_units_guess in SCALES)) {
      throw new HttpError(409, "There's no units question open for this file.");
    }
    const fields =
      answer === "rescale"
        ? { scale_applied: SCALES[upload.original_units_guess], status: "uploaded" }
        : answer === "keep"
          ? { original_units_guess: "mm", status: "uploaded" }
          : null;
    if (!fields) throw new HttpError(400, "answer must be 'rescale' or 'keep'");
    const { error } = await adminClient().from("uploads").update(fields).eq("id", id);
    if (error) throw error;
    await enqueue("filter", id, null, 10);
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}

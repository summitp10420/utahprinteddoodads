// POST /api/uploads/:id/complete -> confirms the file reached storage, then queues the file check.
import { adminClient, enqueue, HttpError, jsonError, ownUpload, requireCaller } from "@/lib/server";

export async function POST(req: Request, ctx: RouteContext<"/api/uploads/[id]/complete">) {
  try {
    const caller = await requireCaller(req);
    const { id } = await ctx.params;
    const upload = await ownUpload(caller, id);
    const folder = upload.storage_path.split("/").slice(0, -1).join("/");
    const name = upload.storage_path.split("/").pop();
    const { data: files, error } = await adminClient().storage.from("uploads").list(folder);
    if (error) throw error;
    const file = files?.find((f) => f.name === name);
    if (!file) throw new HttpError(400, "The upload didn't finish. Please try again.");
    const size = Number(file.metadata?.size ?? upload.size_bytes);
    if (size !== upload.size_bytes) {
      await adminClient().from("uploads").update({ size_bytes: size }).eq("id", id);
    }
    if (upload.status === "uploaded") await enqueue("filter", id, null, 10);
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}

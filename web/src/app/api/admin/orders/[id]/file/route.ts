// POST /api/admin/orders/:id/file {kind: "sliced" | "original"} -> short-lived download URL.
import { requireAdmin } from "@/lib/admin";
import { adminClient, HttpError, jsonError, readJson } from "@/lib/server";

export async function POST(req: Request, ctx: RouteContext<"/api/admin/orders/[id]/file">) {
  try {
    await requireAdmin(req);
    const { id } = await ctx.params;
    const kind = (await readJson(req)).kind;
    const db = adminClient();
    const { data: order } = await db.from("orders").select("quote_id, order_number").eq("id", id).maybeSingle();
    if (!order) throw new HttpError(404, "Order not found.");
    const { data: quote } = await db.from("quotes").select("upload_id, slice_result_id").eq("id", order.quote_id).single();
    let bucket: string, path: string | null, name: string;
    if (kind === "sliced") {
      const { data: s } = await db.from("slice_results").select("sliced_3mf_path").eq("id", quote!.slice_result_id).single();
      bucket = "sliced";
      path = s?.sliced_3mf_path ?? null;
      name = `${order.order_number}-sliced.3mf`;
    } else if (kind === "original") {
      const { data: u } = await db.from("uploads").select("storage_path, original_filename").eq("id", quote!.upload_id).single();
      bucket = "uploads";
      path = u?.storage_path ?? null;
      name = `${order.order_number}-${u?.original_filename ?? "model"}`;
    } else {
      throw new HttpError(400, "kind must be 'sliced' or 'original'");
    }
    if (!path) throw new HttpError(404, "File not found.");
    const { data, error } = await db.storage.from(bucket).createSignedUrl(path, 300, { download: name });
    if (error || !data) throw error ?? new Error("no signed URL");
    return Response.json({ url: data.signedUrl });
  } catch (e) {
    return jsonError(e);
  }
}

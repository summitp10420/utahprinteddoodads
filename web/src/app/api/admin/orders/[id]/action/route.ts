// POST /api/admin/orders/:id/action {action, note?, category?, actual_grams?}
import { ACTIONS, type ActionName, FAILURE_CATEGORIES, requireAdmin, transition } from "@/lib/admin";
import { refundOrder, sendStatusEmail } from "@/lib/orders";
import { adminClient, HttpError, jsonError, readJson } from "@/lib/server";

export async function POST(req: Request, ctx: RouteContext<"/api/admin/orders/[id]/action">) {
  try {
    const a = await requireAdmin(req);
    const { id } = await ctx.params;
    const body = await readJson(req);
    const action = String(body.action ?? "") as ActionName;
    const spec = ACTIONS[action];
    if (!spec) throw new HttpError(400, "Unknown action.");
    const note = typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 2000) : null;
    if ("needsNote" in spec && spec.needsNote && !note) throw new HttpError(400, "Please add a reason.");

    const svc = adminClient();
    const { data: order } = await svc.from("orders").select("*").eq("id", id).maybeSingle();
    if (!order) throw new HttpError(404, "Order not found.");
    if (!(spec.from as readonly string[]).includes(order.status)) {
      throw new HttpError(409, `Can't "${spec.label}" an order that is ${order.status}.`);
    }
    const { data: quote } = await svc.from("quotes").select("slice_result_id").eq("id", order.quote_id).single();
    const latestJob = async () =>
      (await svc.from("print_jobs").select("*").eq("order_id", id).order("attempt", { ascending: false }).limit(1).maybeSingle()).data;
    const result: Record<string, unknown> = { ok: true };

    switch (action) {
      case "start_print": {
        await transition(a, id, "printing", note);
        const prev = await latestJob();
        const { data: printer } = await svc.from("printers").select("id").eq("status", "active").order("name").limit(1).maybeSingle();
        const { error } = await a.db.from("print_jobs").insert({
          order_id: id, printer_id: printer?.id ?? null, slice_result_id: quote!.slice_result_id,
          status: "printing", attempt: (prev?.attempt ?? 0) + 1, started_at: new Date().toISOString(),
        });
        if (error) throw error;
        break;
      }
      case "printed": {
        await transition(a, id, "printed", note);
        const job = await latestJob();
        const grams = Number(body.actual_grams);
        if (job) {
          await a.db.from("print_jobs").update({
            status: "succeeded", finished_at: new Date().toISOString(),
            ...(grams > 0 ? { actual_grams: grams } : {}),
          }).eq("id", job.id);
        }
        break;
      }
      case "failed": {
        const category = String(body.category ?? "");
        if (!(FAILURE_CATEGORIES as readonly string[]).includes(category)) {
          throw new HttpError(400, "Pick what caused the failure (printer, material, file or operator).");
        }
        await transition(a, id, "failed_print", note);
        const job = await latestJob();
        if (job) {
          await a.db.from("print_jobs").update({
            status: "failed", finished_at: new Date().toISOString(), failure_reason: note, failure_category: category,
          }).eq("id", job.id);
        }
        break;
      }
      case "ready": {
        await transition(a, id, "ready_for_pickup", note);
        result.emailed = await sendStatusEmail(id, "ready", note);
        break;
      }
      case "refuse": {
        await a.db.from("orders").update({ refused_reason: note }).eq("id", id);
        await transition(a, id, "refused", note);
        const refund = await refundOrder(id);
        result.refund = refund;
        if (refund.ok) await transition(a, id, "refunded", `Stripe refund ${refund.refundId}`);
        result.emailed = await sendStatusEmail(id, "refused", note, refund.ok ? refund.amountCents : 0);
        break;
      }
      case "refund": {
        const refund = await refundOrder(id);
        result.refund = refund;
        if (!refund.ok) throw new HttpError(502, `Refund failed: ${refund.error}`);
        await transition(a, id, "refunded", `Stripe refund ${refund.refundId}`);
        break;
      }
      default:
        await transition(a, id, spec.to, note);
    }

    if (note) {
      await a.db.from("admin_notes").insert({ entity_type: "order", entity_id: id, author_id: a.userId,
                                              body: `[${spec.label}] ${note}` });
    }
    return Response.json(result);
  } catch (e) {
    return jsonError(e);
  }
}

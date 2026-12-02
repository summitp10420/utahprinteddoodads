// POST /api/uploads/:id/accept {finding_ids: string[]} -> records "I accept" for WARN findings,
// with time, IP and browser (needed to stand up to chargebacks, DECISIONS #8).
import { adminClient, HttpError, jsonError, ownUpload, readJson, requireCaller } from "@/lib/server";

export async function POST(req: Request, ctx: RouteContext<"/api/uploads/[id]/accept">) {
  try {
    const caller = await requireCaller(req);
    const { id } = await ctx.params;
    await ownUpload(caller, id);
    const ids = (await readJson(req)).finding_ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 50) throw new HttpError(400, "finding_ids required");

    const db = adminClient();
    const { data: latest } = await db.from("filter_results").select("id").eq("upload_id", id)
      .order("ran_at", { ascending: false }).limit(1).maybeSingle();
    if (!latest) throw new HttpError(409, "This file hasn't been checked yet.");
    const { data: findings } = await db.from("filter_findings").select("id")
      .eq("filter_result_id", latest.id).eq("requires_acceptance", true).in("id", ids.map(String));
    const valid = new Set((findings ?? []).map((f) => f.id));
    if (valid.size !== new Set(ids).size) throw new HttpError(400, "Unknown or outdated warning.");

    const { error } = await db.from("finding_acceptances").upsert(
      [...valid].map((fid) => ({
        filter_finding_id: fid, customer_id: caller.customerId, ip: caller.ip, user_agent: caller.userAgent?.slice(0, 500),
      })),
      { onConflict: "filter_finding_id,customer_id", ignoreDuplicates: true },
    );
    if (error) throw error;
    return Response.json({ accepted: [...valid] });
  } catch (e) {
    return jsonError(e);
  }
}

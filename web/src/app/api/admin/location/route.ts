// POST /api/admin/location {line1, line2?, city, state, postal_code} -> the pickup address
// (used for Stripe Tax and the "ready for pickup" email). Stored in the database, never in code.
import { requireAdmin } from "@/lib/admin";
import { HttpError, jsonError, readJson } from "@/lib/server";

export async function POST(req: Request) {
  try {
    const a = await requireAdmin(req);
    const b = await readJson(req);
    const s = (k: string, max = 120) => String(b[k] ?? "").trim().slice(0, max);
    const address = { line1: s("line1"), line2: s("line2") || undefined, city: s("city"), state: s("state", 2).toUpperCase(),
                      postal_code: s("postal_code", 10), country: "US" };
    if (!address.line1 || !address.city) throw new HttpError(400, "Street and city are required.");
    if (!/^[A-Z]{2}$/.test(address.state)) throw new HttpError(400, "State must be 2 letters (UT).");
    if (!/^\d{5}(-\d{4})?$/.test(address.postal_code)) throw new HttpError(400, "ZIP must look like 84103.");
    const { data, error } = await a.db.from("locations")
      .update({ address, city: address.city, state: address.state }).eq("is_pickup_point", true).select("id");
    if (error) throw error;
    if (!data?.length) throw new HttpError(404, "No pickup location found.");
    return Response.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}

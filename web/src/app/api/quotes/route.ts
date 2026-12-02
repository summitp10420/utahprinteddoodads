// POST /api/quotes {spec_selection_id} -> prices the spec's finished slice and stores a quote
// with a frozen copy of every rate used. Quotes are computed only here, on the server.
import { formatDuration, priceQuote, pricingConfigFrom, PRICING_KEYS, PRICING_VERSION } from "@/lib/pricing";
import { adminClient, configRows, HttpError, jsonError, ownUpload, readJson, requireCaller } from "@/lib/server";

export async function POST(req: Request) {
  try {
    const caller = await requireCaller(req);
    const specId = String((await readJson(req)).spec_selection_id ?? "");
    const db = adminClient();
    const { data: spec } = await db.from("spec_selections").select("*").eq("id", specId).maybeSingle();
    if (!spec) throw new HttpError(404, "Settings not found.");
    const upload = await ownUpload(caller, spec.upload_id);
    if (upload.status === "rejected") throw new HttpError(409, "This file can't be printed.");

    const { data: slice } = await db.from("slice_results").select("*").eq("spec_selection_id", specId)
      .eq("status", "succeeded").order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (!slice) throw new HttpError(409, "Still calculating. Try again in a moment.");
    if (slice.max_per_plate && spec.quantity > slice.max_per_plate) {
      throw new HttpError(400, `Up to ${slice.max_per_plate} copies fit on one plate for these settings.`);
    }
    const { data: material } = await db.from("materials").select("*").eq("id", spec.material_id).single();
    const { values, maxVersion } = await configRows();
    const cfg = pricingConfigFrom(values);
    const ttlDays = Number(values.quote_ttl_days ?? 7);

    const price = priceQuote({
      gramsTotal: Number(slice.grams_total), printTimeS: slice.print_time_s, quantity: spec.quantity,
      materialCostPerGCents: Number(material.cost_per_g_cents),
      materialLabel: `${material.brand_line} ${material.color_name}`,
    }, cfg);

    const snapshot = {
      pricing_version: PRICING_VERSION,
      config: Object.fromEntries(PRICING_KEYS.map((k) => [k, cfg[k]])),
      material: { id: material.id, label: `${material.brand_line} ${material.color_name}`,
                  cost_per_g_cents: Number(material.cost_per_g_cents) },
      slice: { id: slice.id, grams_total: Number(slice.grams_total), print_time_s: slice.print_time_s,
               print_time: formatDuration(slice.print_time_s), max_per_plate: slice.max_per_plate },
      machine_rate_cents_per_hour: price.machineRateCentsPerHour,
      quantity: spec.quantity,
    };
    await db.from("quotes").update({ status: "superseded" }).eq("upload_id", upload.id).eq("status", "active");
    const { data: quote, error } = await db.from("quotes").insert({
      customer_id: caller.customerId, upload_id: upload.id, spec_selection_id: spec.id, slice_result_id: slice.id,
      line_items: price.lineItems, subtotal_cents: price.subtotalCents,
      minimum_adjustment_cents: price.minimumAdjustmentCents, total_cents: price.totalCents,
      rates_snapshot: snapshot, config_version: maxVersion,
      expires_at: new Date(Date.now() + ttlDays * 86400_000).toISOString(),
    }).select("id, line_items, subtotal_cents, minimum_adjustment_cents, total_cents, expires_at, status").single();
    if (error) throw error;
    return Response.json({ quote, settings_used: slice.settings_used, unit_price_cents: price.unitPriceCents });
  } catch (e) {
    return jsonError(e);
  }
}

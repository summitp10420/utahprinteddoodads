// POST /api/checkout {quote_id, email, name?, terms_version, accept_terms: true}
// -> creates (or reuses) the order and a Stripe Checkout session (test mode); returns its URL.
import { orderToken, siteUrl, stripe, TAX_CODE } from "@/lib/orders";
import { adminClient, HttpError, jsonError, ownUpload, readJson, requireCaller } from "@/lib/server";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function POST(req: Request) {
  try {
    const caller = await requireCaller(req);
    const body = await readJson(req);
    const email = String(body.email ?? "").trim().toLowerCase();
    const name = String(body.name ?? "").trim().slice(0, 120) || null;
    if (!EMAIL.test(email) || email.length > 254) throw new HttpError(400, "Please enter a valid email address.");
    if (body.accept_terms !== true) throw new HttpError(400, "Please accept the terms to continue.");

    const db = adminClient();
    const { data: quote } = await db.from("quotes").select("*").eq("id", String(body.quote_id ?? "")).maybeSingle();
    if (!quote || quote.customer_id !== caller.customerId) throw new HttpError(404, "Quote not found.");
    if (quote.status !== "active") throw new HttpError(409, "This quote has changed. Please review the latest price.");
    if (new Date(quote.expires_at) < new Date()) throw new HttpError(409, "This quote has expired. Change any setting to get a fresh one.");
    const upload = await ownUpload(caller, quote.upload_id);
    if (upload.status === "rejected") throw new HttpError(409, "This file can't be printed.");

    // Terms: the version the customer saw must be the current one.
    const { data: terms } = await db.from("terms_versions").select("version")
      .lte("effective_at", new Date().toISOString()).order("effective_at", { ascending: false }).limit(1).single();
    if (!terms) throw new Error("no terms published");
    if (body.terms_version !== terms.version) throw new HttpError(409, "Our terms changed. Please reload and review them.");

    // Every warning on the latest file check must be accepted (DECISIONS #8).
    const { data: fr } = await db.from("filter_results").select("id").eq("upload_id", upload.id)
      .order("ran_at", { ascending: false }).limit(1).single();
    if (!fr) throw new HttpError(409, "This file hasn't been checked yet.");
    const { data: warns } = await db.from("filter_findings").select("id").eq("filter_result_id", fr.id).eq("requires_acceptance", true);
    const { data: acc } = await db.from("finding_acceptances").select("filter_finding_id")
      .eq("customer_id", caller.customerId).in("filter_finding_id", (warns ?? []).map((w) => w.id));
    if ((acc?.length ?? 0) < (warns?.length ?? 0)) throw new HttpError(409, "Please accept the notes about your file first.");

    // Customer contact details (the anonymous visitor becomes identifiable here).
    const { data: customer } = await db.from("customers").update({ email, ...(name ? { name } : {}) })
      .eq("id", caller.customerId).select("*").single();

    // Pickup location: Stripe Tax uses its address (DECISIONS #5).
    const { data: loc } = await db.from("locations").select("*").eq("is_pickup_point", true).order("name").limit(1).single();
    const addr = loc.address as Record<string, string>;
    if (!addr?.postal_code) throw new Error("pickup location has no address (set locations.address)");

    // One order per quote; reuse it if the customer comes back to pay.
    let { data: order } = await db.from("orders").select("*").eq("quote_id", quote.id).maybeSingle();
    if (order && order.status !== "awaiting_payment") throw new HttpError(409, "This quote is already ordered.");
    if (!order) {
      const reasons = warns?.length ? ["warn_accepted"] : [];
      const ins = await db.from("orders").insert({
        customer_id: caller.customerId, quote_id: quote.id, fulfillment: "pickup", pickup_location_id: loc.id,
        needs_review_reason: reasons, terms_version: terms.version, terms_accepted_at: new Date().toISOString(),
      }).select("*").single();
      if (ins.error) throw ins.error;
      order = ins.data;
    }

    const s = stripe();
    const stripeAddress = { line1: addr.line1, city: addr.city, state: addr.state, postal_code: addr.postal_code, country: addr.country ?? "US" };
    let stripeCustomerId = customer.stripe_customer_id as string | null;
    if (stripeCustomerId) {
      await s.customers.update(stripeCustomerId, { email, name: name ?? undefined, address: stripeAddress });
    } else {
      const c = await s.customers.create({ email, name: name ?? undefined, address: stripeAddress,
                                           metadata: { customer_id: caller.customerId } });
      stripeCustomerId = c.id;
      await db.from("customers").update({ stripe_customer_id: c.id }).eq("id", caller.customerId);
    }

    const { data: spec } = await db.from("spec_selections").select("quantity").eq("id", quote.spec_selection_id).single();
    const items = (quote.line_items as { label: string; qty: number; total_cents: number }[])
      .map((li) => `${li.label}${li.qty > 1 ? ` ×${li.qty}` : ""}`).join("; ");
    const token = orderToken(order.id);
    const params = {
      mode: "payment" as const,
      customer: stripeCustomerId,
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "usd", unit_amount: quote.total_cents, tax_behavior: "exclusive" as const,
          product_data: { name: `3D print: ${upload.original_filename} × ${spec?.quantity ?? 1}`,
                          description: items.slice(0, 500), tax_code: TAX_CODE },
        },
      }],
      metadata: { order_id: order.id, quote_id: quote.id },
      payment_intent_data: { metadata: { order_id: order.id, order_number: order.order_number } },
      success_url: `${siteUrl()}/orders/${order.id}?t=${token}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${siteUrl()}/upload/${upload.id}?canceled=1`,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    };
    let session;
    try {
      session = await s.checkout.sessions.create({ ...params, automatic_tax: { enabled: true } });
    } catch (e) {
      // Stripe Tax not set up yet: take the payment without tax and flag the order for review.
      if (!(e instanceof Error && /tax/i.test(e.message))) throw e;
      console.warn("Stripe Tax unavailable, checkout without tax:", e.message);
      session = await s.checkout.sessions.create(params);
      await db.from("orders").update({ needs_review_reason: [...new Set([...(order.needs_review_reason ?? []), "tax_not_calculated"])] })
        .eq("id", order.id);
    }
    const pay = await db.from("payments").insert({
      order_id: order.id, stripe_checkout_session_id: session.id, amount_cents: quote.total_cents, status: "pending",
    });
    if (pay.error) throw pay.error;
    return Response.json({ url: session.url, order_id: order.id });
  } catch (e) {
    return jsonError(e);
  }
}

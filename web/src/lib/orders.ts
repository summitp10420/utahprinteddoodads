// Orders, payments, Stripe and email (server only).
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import nodemailer from "nodemailer";
import Stripe from "stripe";
import { formatCents, formatDuration } from "@/lib/pricing";
import { adminClient, HttpError } from "@/lib/server";

// ------------------------------------------------------------------ signed order links
// Emails link to /orders/<id>?t=<token>; the token proves the link came from us (no login needed).

function linkSecret(): string {
  const s = process.env.ORDER_LINK_SECRET;
  if (!s || s.length < 16) throw new Error("ORDER_LINK_SECRET is not set");
  return s;
}

export function orderToken(orderId: string): string {
  return createHmac("sha256", linkSecret()).update(`order:${orderId}`).digest("base64url").slice(0, 32);
}

export function verifyOrderToken(orderId: string, token: string | undefined | null): boolean {
  if (!token) return false;
  const a = Buffer.from(orderToken(orderId));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
}

export function orderUrl(orderId: string): string {
  return `${siteUrl()}/orders/${orderId}?t=${orderToken(orderId)}`;
}

// ------------------------------------------------------------------ Stripe

let stripeClient: Stripe | null = null;

export function stripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || key === "replace-me") throw new HttpError(503, "Checkout isn't set up yet (STRIPE_SECRET_KEY is not set).");
  if (!key.startsWith("sk_test_") && process.env.ALLOW_LIVE_STRIPE !== "1") {
    // Proof of concept: refuse live keys unless explicitly allowed (CLAUDE.md: Stripe test mode).
    throw new Error("Only Stripe test-mode keys (sk_test_) are allowed in the POC");
  }
  stripeClient ??= new Stripe(key);
  return stripeClient;
}

// General tangible goods (confirm with a CPA, PLAN.md §6).
export const TAX_CODE = "txcd_99999999";

// ------------------------------------------------------------------ email

export function emailConfigured(): boolean {
  const { SMTP_HOST, SMTP_USER, SMTP_PASSWORD } = process.env;
  return !!(SMTP_HOST && SMTP_USER && SMTP_PASSWORD && SMTP_USER !== "replace-me" && SMTP_PASSWORD !== "replace-me");
}

function mailer() {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD } = process.env;
  if (!emailConfigured() || !SMTP_HOST || !SMTP_USER || !SMTP_PASSWORD) return null;
  return nodemailer.createTransport({
    host: SMTP_HOST, port: Number(SMTP_PORT ?? 465), secure: Number(SMTP_PORT ?? 465) === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASSWORD },
  });
}

/** Reserved test domains (RFC 2606/6761): automated tests use them; never send real mail there. */
export function isTestAddress(email: string | null | undefined): boolean {
  const domain = (email ?? "").toLowerCase().split("@")[1] ?? "";
  return /(^|\.)example\.(com|net|org)$/.test(domain) || /\.(test|invalid|example|localhost)$/.test(domain);
}

export async function sendEmail(to: string, subject: string, text: string): Promise<boolean> {
  if (isTestAddress(to)) {
    console.info(`test address; skipped "${subject}"`);
    return false;
  }
  const t = mailer();
  if (!t) {
    console.warn(`email not configured; skipped "${subject}"`);
    return false;
  }
  try {
    await t.sendMail({ from: process.env.EMAIL_FROM || process.env.SMTP_USER, to, subject, text });
    return true;
  } catch (e) {
    console.error(`email "${subject}" failed:`, e instanceof Error ? e.message : e);
    return false;
  }
}

// ------------------------------------------------------------------ order details (for pages + emails)

export async function orderDetails(orderId: string) {
  const db = adminClient();
  const { data: order } = await db.from("orders").select("*").eq("id", orderId).maybeSingle();
  if (!order) return null;
  const [{ data: quote }, { data: customer }, { data: payments }, { data: history }] = await Promise.all([
    db.from("quotes").select("*").eq("id", order.quote_id).single(),
    db.from("customers").select("email, name").eq("id", order.customer_id).single(),
    db.from("payments").select("*").eq("order_id", orderId).order("created_at"),
    db.from("order_status_history").select("to_status, created_at, note").eq("order_id", orderId).order("created_at"),
  ]);
  const { data: upload } = await db.from("uploads").select("original_filename, bbox_mm").eq("id", quote.upload_id).single();
  const { data: slice } = await db.from("slice_results").select("settings_used, grams_total, print_time_s")
    .eq("id", quote.slice_result_id).single();
  const { data: spec } = await db.from("spec_selections").select("quantity").eq("id", quote.spec_selection_id).single();
  return { order, quote, customer, payments: payments ?? [], history: history ?? [], upload, slice, quantity: spec?.quantity ?? 1 };
}

export const STATUS_TEXT: Record<string, string> = {
  awaiting_payment: "Waiting for payment",
  paid: "Paid",
  in_review: "Paid · we're reviewing your file",
  on_hold: "On hold · we'll contact you",
  approved: "Approved · waiting to print",
  printing: "Printing",
  printed: "Printed",
  failed_print: "Reprinting",
  ready_for_pickup: "Ready for pickup",
  shipped: "Shipped",
  completed: "Completed",
  canceled: "Canceled",
  expired: "Expired (not paid)",
  refused: "We can't print this order",
  refunded: "Refunded",
};

// ------------------------------------------------------------------ payment results (webhook + return page)

type Session = Stripe.Checkout.Session;

/** Record a completed Checkout Session. Idempotent: safe to call from the webhook and the return
 *  page at the same time. Returns true if this call did the work. */
export async function markPaid(session: Session, eventId?: string): Promise<boolean> {
  if (session.payment_status !== "paid") return false;
  const db = adminClient();
  // Only one caller wins the pending -> succeeded update.
  const { data: payment } = await db.from("payments")
    .update({
      status: "succeeded",
      amount_cents: session.amount_total ?? 0,
      tax_cents: session.total_details?.amount_tax ?? 0,
      currency: session.currency ?? "usd",
      stripe_payment_intent_id: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null,
      ...(eventId ? { raw_event_ids: [eventId] } : {}),
    })
    .eq("stripe_checkout_session_id", session.id).eq("status", "pending")
    .select("*").maybeSingle();
  if (!payment) return false;

  const orderId = payment.order_id;
  const { data: order } = await db.from("orders").select("*").eq("id", orderId).single();
  await db.from("quotes").update({ status: "converted", tax_cents: payment.tax_cents }).eq("id", order.quote_id);
  if (order.status === "awaiting_payment") {
    const paid = await db.rpc("transition_order", { p_order_id: orderId, p_to: "paid", p_note: `Stripe ${session.id}`, p_actor_kind: "stripe" });
    if (paid.error) throw paid.error;
    // Every paid order goes to manual review (PLAN.md §3 step 9).
    const review = await db.rpc("transition_order", { p_order_id: orderId, p_to: "in_review", p_note: "automatic after payment", p_actor_kind: "system" });
    if (review.error) throw review.error;
  }
  await sendOrderEmails(orderId);
  return true;
}

export async function markExpired(session: Session): Promise<void> {
  const db = adminClient();
  const { data: payment } = await db.from("payments").update({ status: "failed" })
    .eq("stripe_checkout_session_id", session.id).eq("status", "pending").select("order_id").maybeSingle();
  if (!payment) return;
  const { data: order } = await db.from("orders").select("status").eq("id", payment.order_id).single();
  if (order?.status === "awaiting_payment") {
    // Another checkout attempt for the same order may still be open.
    const { data: open } = await db.from("payments").select("id").eq("order_id", payment.order_id).eq("status", "pending");
    if (!open?.length) {
      await db.rpc("transition_order", { p_order_id: payment.order_id, p_to: "expired", p_note: `Stripe session ${session.id} expired`, p_actor_kind: "stripe" });
    }
  }
}

async function sendOrderEmails(orderId: string) {
  const d = await orderDetails(orderId);
  if (!d) return;
  const pay = d.payments.find((p) => p.status === "succeeded");
  const s = (d.slice?.settings_used ?? {}) as Record<string, unknown>;
  const lines = [
    `Order ${d.order.order_number}`,
    `File: ${d.upload?.original_filename} × ${d.quantity}`,
    `Material: ${s.material ?? ""} · ${s.process ?? ""} · ${s.infill_pct ?? ""}% infill · ${s.walls ?? ""} walls · supports ${s.supports ?? ""}`,
    `Per part: ${Number(d.slice?.grams_total).toFixed(1)} g · ${formatDuration(d.slice?.print_time_s ?? 0)}`,
    "",
    ...(d.quote.line_items as { label: string; qty: number; total_cents: number }[])
      .map((li) => `${li.label}${li.qty > 1 ? ` × ${li.qty}` : ""}: ${formatCents(li.total_cents)}`),
    `Sales tax: ${formatCents(pay?.tax_cents ?? 0)}`,
    `Total paid: ${formatCents(pay?.amount_cents ?? d.quote.total_cents)}`,
  ];
  if (d.customer?.email) {
    await sendEmail(d.customer.email, `Order ${d.order.order_number} received`, [
      "Thanks for your order! We'll review your file, print it, and email you when it's ready for pickup in Salt Lake City.",
      "", ...lines, "", `View your order: ${orderUrl(orderId)}`, "",
      "Utah Printed Doodads · McBrier Tools LLC",
      "(Test mode: this is not a real order.)",
    ].join("\n"));
  }
  const admin = process.env.ADMIN_EMAIL;
  if (admin && admin !== "replace-me" && !isTestAddress(d.customer?.email)) {
    await sendEmail(admin, `New paid order ${d.order.order_number} (${formatCents(pay?.amount_cents ?? 0)})`, [
      "A new order is waiting for review.", "", ...lines, "",
      `Customer: ${d.customer?.email ?? "unknown"}`,
      `Needs review because: ${(d.order.needs_review_reason ?? []).join(", ") || "all orders are reviewed"}`,
      `Order page: ${orderUrl(orderId)}`,
    ].join("\n"));
  }
}

// ------------------------------------------------------------------ refunds and status emails (admin)

export async function pickupAddressText(): Promise<string> {
  const { data: loc } = await adminClient().from("locations").select("name, address").eq("is_pickup_point", true)
    .order("name").limit(1).maybeSingle();
  const a = (loc?.address ?? {}) as Record<string, string>;
  return [a.line1, a.line2, [a.city, a.state, a.postal_code].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

export type RefundResult = { ok: true; refundId: string; amountCents: number } | { ok: false; error: string };

/** Refund the order's successful payment in full (idempotent per payment). */
export async function refundOrder(orderId: string): Promise<RefundResult> {
  const db = adminClient();
  const { data: pay } = await db.from("payments").select("*").eq("order_id", orderId)
    .in("status", ["succeeded", "partially_refunded"]).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!pay) return { ok: false, error: "no successful payment to refund" };
  if (!pay.stripe_payment_intent_id) return { ok: false, error: "payment has no Stripe payment intent" };
  try {
    const refund = await stripe().refunds.create(
      { payment_intent: pay.stripe_payment_intent_id, metadata: { order_id: orderId } },
      { idempotencyKey: `refund-${pay.id}` },
    );
    await db.from("payments").update({ status: "refunded", refunded_cents: refund.amount }).eq("id", pay.id);
    return { ok: true, refundId: refund.id, amountCents: refund.amount };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Customer emails for admin status changes. Returns whether an email was sent. */
export async function sendStatusEmail(orderId: string, kind: "ready" | "refused", note: string | null,
                                      refundedCents = 0): Promise<boolean> {
  const d = await orderDetails(orderId);
  if (!d?.customer?.email) return false;
  const n = d.order.order_number;
  const footer = ["", `Your order: ${orderUrl(orderId)}`, "", "Utah Printed Doodads · McBrier Tools LLC", "(Test mode: this is not a real order.)"];
  if (kind === "ready") {
    const addr = await pickupAddressText();
    return sendEmail(d.customer.email, `Order ${n} is ready for pickup`, [
      `Good news: your order ${n} (${d.upload?.original_filename} × ${d.quantity}) is printed and ready for pickup.`, "",
      `Pickup address: ${addr || "Salt Lake City, UT (we'll send the address separately)"}`,
      ...(note ? ["", note] : []), ...footer,
    ].join("\n"));
  }
  return sendEmail(d.customer.email, `Order ${n}: we can't print this one`, [
    `Sorry, we're not able to print order ${n} (${d.upload?.original_filename}).`, "",
    `Reason: ${note ?? "see your order page"}`, "",
    refundedCents > 0 ? `We've refunded ${formatCents(refundedCents)} to your card. It can take 5–10 days to appear.`
                      : "We'll refund your payment and email you when it's done.",
    ...footer,
  ].join("\n"));
}

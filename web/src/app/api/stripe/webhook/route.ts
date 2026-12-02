// POST /api/stripe/webhook: Stripe events, verified by signature. Idempotent via stripe_events.
import type Stripe from "stripe";
import { markExpired, markPaid, stripe } from "@/lib/orders";
import { adminClient } from "@/lib/server";

export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const sig = req.headers.get("stripe-signature");
  if (!secret || secret === "replace-me" || !sig) return new Response("webhook not configured", { status: 400 });

  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(await req.text(), sig, secret);
  } catch (e) {
    return new Response(`bad signature: ${e instanceof Error ? e.message : ""}`, { status: 400 });
  }

  const db = adminClient();
  const { error: dup } = await db.from("stripe_events").insert({ event_id: event.id, type: event.type, payload: event });
  if (dup) {
    // 23505 = already received (Stripe retries); anything else is a real error -> let Stripe retry.
    return dup.code === "23505" ? Response.json({ duplicate: true }) : new Response("db error", { status: 500 });
  }
  try {
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        await markPaid(event.data.object as Stripe.Checkout.Session, event.id);
        break;
      case "checkout.session.expired":
      case "checkout.session.async_payment_failed":
        await markExpired(event.data.object as Stripe.Checkout.Session);
        break;
    }
    await db.from("stripe_events").update({ processed_at: new Date().toISOString() }).eq("event_id", event.id);
    return Response.json({ received: true });
  } catch (e) {
    console.error("webhook handling failed", event.id, e);
    // Remove the record so Stripe's retry is processed again.
    await db.from("stripe_events").delete().eq("event_id", event.id);
    return new Response("handler error", { status: 500 });
  }
}

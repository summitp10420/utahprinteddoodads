import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { emailConfigured, markPaid, orderDetails, STATUS_TEXT, stripe, verifyOrderToken } from "@/lib/orders";
import { formatCents, formatDuration } from "@/lib/pricing";

export default function OrderPage({ params, searchParams }: PageProps<"/orders/[id]">) {
  return (
    <Suspense fallback={<p className="text-slate-500">Loading your order…</p>}>
      <OrderView params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function OrderView({ params, searchParams }: Pick<PageProps<"/orders/[id]">, "params" | "searchParams">) {
  await connection(); // per-request page: payment status, Stripe lookups and dates must never be prerendered
  const { id } = await params;
  const sp = await searchParams;
  const token = typeof sp.t === "string" ? sp.t : undefined;
  if (!verifyOrderToken(id, token)) {
    return <p className="text-slate-600">This order link isn&apos;t valid. Use the link from your confirmation email.</p>;
  }

  // Returning from Stripe: confirm the payment directly (the webhook does the same; whichever is first wins).
  if (typeof sp.session_id === "string" && sp.session_id.startsWith("cs_")) {
    try {
      const session = await stripe().checkout.sessions.retrieve(sp.session_id);
      if (session.metadata?.order_id === id) await markPaid(session);
    } catch (e) {
      console.error("could not confirm Stripe session", e);
    }
  }

  const d = await orderDetails(id);
  if (!d) return <p className="text-slate-600">Order not found.</p>;
  const pay = d.payments.find((p) => p.status === "succeeded");
  const s = (d.slice?.settings_used ?? {}) as Record<string, unknown>;
  const items = d.quote.line_items as { kind: string; label: string; qty: number; total_cents: number }[];

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <p className="text-sm text-slate-500">Order {d.order.order_number}</p>
        <h1 className="text-2xl font-semibold" data-testid="order-status">{STATUS_TEXT[d.order.status] ?? d.order.status}</h1>
        {pay && sp.session_id && (
          <p className="mt-1 text-green-700">
            Payment received. Thank you!{" "}
            {emailConfigured() ? "A confirmation email is on its way." : "Bookmark this page: it's your link to check on your order."}
          </p>
        )}
        {d.order.status === "awaiting_payment" && (
          <p className="mt-1 text-slate-600">We haven&apos;t received payment yet. <Link className="text-blue-600 underline" href={`/upload/${d.quote.upload_id}`}>Back to your quote</Link></p>
        )}
      </div>

      <section className="space-y-2 rounded-lg border border-slate-200 p-4 text-sm">
        <h2 className="font-semibold">{d.upload?.original_filename} × {d.quantity}</h2>
        <p className="text-slate-600">
          {String(s.material ?? "")} · {String(s.process ?? "")} · {String(s.infill_pct ?? "")}% infill · {String(s.walls ?? "")} walls · supports {String(s.supports ?? "")}
          <br />Per part: {Number(d.slice?.grams_total).toFixed(1)} g · {formatDuration(d.slice?.print_time_s ?? 0)}
        </p>
        <table className="w-full">
          <tbody>
            {items.map((li) => (
              <tr key={li.kind}><td className="py-0.5">{li.label}{li.qty > 1 && ` × ${li.qty}`}</td><td className="text-right tabular-nums">{formatCents(li.total_cents)}</td></tr>
            ))}
            <tr><td className="py-0.5">Sales tax</td><td className="text-right tabular-nums">{pay ? formatCents(pay.tax_cents) : "at checkout"}</td></tr>
            <tr className="border-t border-slate-200 font-semibold">
              <td className="pt-1">{pay ? "Total paid" : "Total before tax"}</td>
              <td className="pt-1 text-right tabular-nums" data-testid="order-total">{formatCents(pay ? pay.amount_cents : d.quote.total_cents)}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className="space-y-1 text-sm text-slate-600">
        <h2 className="font-semibold text-slate-900">Pickup</h2>
        <p>Local pickup in Salt Lake City, UT. We&apos;ll email you the address and a time when your order is ready.</p>
        <p>Questions? Reply to your confirmation email. Keep this link: it&apos;s how you check your order.</p>
      </section>

      <section className="text-xs text-slate-500">
        <h2 className="font-semibold">History</h2>
        <ul>{d.history.map((h, i) => <li key={i}>{new Date(h.created_at).toLocaleString()}: {STATUS_TEXT[h.to_status] ?? h.to_status}</li>)}</ul>
        <p className="mt-2">Terms version {d.order.terms_version}, accepted {new Date(d.order.terms_accepted_at).toLocaleString()}. Test mode: no real charge.</p>
      </section>
    </div>
  );
}

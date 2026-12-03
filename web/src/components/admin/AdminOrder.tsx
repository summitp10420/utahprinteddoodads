"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ACTIONS, type ActionName, FAILURE_CATEGORIES } from "@/lib/adminActions";
import { adminApi, dollars, supabase } from "@/lib/browser";

/* eslint-disable @typescript-eslint/no-explicit-any -- rows straight from PostgREST */
type Data = {
  order: any; quote: any; upload: any; spec: any; slice: any; findings: any[]; accepted: Record<string, any>;
  payments: any[]; history: any[]; jobs: any[]; notes: any[];
};

const SLICE_COLS = "id, status, grams_total, grams_model, grams_support, print_time_s, max_per_plate, bbox_mm, settings_used, slicer_warnings, error";

const fmtTime = (s: number) => {
  const m = Math.round((s ?? 0) / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

export default function AdminOrder({ id }: { id: string }) {
  const [d, setD] = useState<Data | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [note, setNote] = useState("");
  const [category, setCategory] = useState("");
  const [grams, setGrams] = useState("");
  const [newNote, setNewNote] = useState("");

  const load = useCallback(async () => {
    const sb = supabase();
    const { data: order } = await sb.from("orders").select("*, customers(email, name, phone)").eq("id", id).maybeSingle();
    if (!order) return setD(null);
    const { data: quote } = await sb.from("quotes").select("*").eq("id", order.quote_id).single();
    const [upload, spec, slice, fr, payments, history, jobs, notes] = await Promise.all([
      sb.from("uploads").select("id, original_filename, file_type, size_bytes, bbox_mm, scale_applied, volume_mm3, triangle_count").eq("id", quote.upload_id).single(),
      sb.from("spec_selections").select("*").eq("id", quote.spec_selection_id).single(),
      sb.from("slice_results").select(SLICE_COLS).eq("id", quote.slice_result_id).single(),
      sb.from("filter_results").select("outcome, filter_findings(id, code, severity, message, requires_acceptance)")
        .eq("upload_id", quote.upload_id).order("ran_at", { ascending: false }).limit(1).maybeSingle(),
      sb.from("payments").select("*").eq("order_id", id).order("created_at"),
      sb.from("order_status_history").select("*").eq("order_id", id).order("created_at"),
      sb.from("print_jobs").select("*").eq("order_id", id).order("attempt"),
      sb.from("admin_notes").select("*").eq("entity_type", "order").eq("entity_id", id).order("created_at"),
    ]);
    const findings = (fr.data?.filter_findings ?? []) as any[];
    const { data: acc } = findings.length
      ? await sb.from("finding_acceptances").select("*").in("filter_finding_id", findings.map((f) => f.id))
      : { data: [] };
    setD({
      order, quote, upload: upload.data, spec: spec.data, slice: slice.data, findings,
      accepted: Object.fromEntries((acc ?? []).map((x: any) => [x.filter_finding_id, x])),
      payments: payments.data ?? [], history: history.data ?? [], jobs: jobs.data ?? [], notes: notes.data ?? [],
    });
  }, [id]);

  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  async function act(action: ActionName) {
    const spec = ACTIONS[action];
    if ("needsNote" in spec && spec.needsNote && !note.trim()) {
      setMsg({ ok: false, text: "Write a reason in the box first." });
      return;
    }
    if (action === "refuse" && !window.confirm("Refuse this order and refund the customer in full?")) return;
    setBusy(action);
    setMsg(null);
    try {
      const r = await adminApi<{ emailed?: boolean; refund?: { ok: boolean; error?: string } }>(
        `/api/admin/orders/${id}/action`, { action, note, category, actual_grams: grams ? Number(grams) : undefined });
      const extra = [
        r.emailed === true ? "customer emailed" : r.emailed === false ? "customer NOT emailed (check email settings)" : "",
        r.refund ? (r.refund.ok ? "refunded" : `refund FAILED: ${r.refund.error}`) : "",
      ].filter(Boolean).join(" · ");
      setMsg({ ok: !(r.refund && !r.refund.ok), text: `${spec.label}: done${extra ? ` (${extra})` : ""}` });
      setNote(""); setCategory(""); setGrams("");
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed" });
    } finally {
      setBusy(null);
    }
  }

  async function download(kind: "sliced" | "original") {
    try {
      const { url } = await adminApi<{ url: string }>(`/api/admin/orders/${id}/file`, { kind });
      window.location.assign(url);
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Download failed" });
    }
  }

  async function addNote() {
    try {
      await adminApi(`/api/admin/orders/${id}/note`, { body: newNote });
      setNewNote("");
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Could not save note" });
    }
  }

  if (d === undefined) return <p className="text-slate-500">Loading…</p>;
  if (d === null) return <p>Order not found. <Link className="text-blue-600 underline" href="/admin">Back</Link></p>;

  const o = d.order;
  const s = (d.slice?.settings_used ?? {}) as Record<string, any>;
  const pay = d.payments.find((p) => ["succeeded", "refunded", "partially_refunded"].includes(p.status));
  const available = (Object.keys(ACTIONS) as ActionName[]).filter((k) => (ACTIONS[k].from as readonly string[]).includes(o.status));
  const warns = d.findings.filter((f) => f.severity === "warn");

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_340px]">
      <div className="space-y-6">
        <div>
          <Link href="/admin" className="text-sm text-blue-700 underline">← Orders</Link>
          <h1 className="mt-1 text-2xl font-semibold">{o.order_number} <span className="text-base font-normal text-slate-500">· {o.status}</span></h1>
          {o.needs_review_reason?.length > 0 && <p className="text-sm text-amber-700">Review because: {o.needs_review_reason.join(", ")}</p>}
          {o.refused_reason && <p className="text-sm text-red-700">Refused: {o.refused_reason}</p>}
        </div>

        <Section title="Part">
          <p><strong className="break-all">{d.upload?.original_filename}</strong> × {d.spec?.quantity}
            {" "}· {d.upload?.bbox_mm?.map((x: number) => Number(x).toFixed(1)).join(" × ")} mm
            {Number(d.upload?.scale_applied) !== 1 && ` (customer-accepted scale ×${d.upload?.scale_applied})`}</p>
          <p className="text-slate-600">{s.material} · {s.process} · {s.infill_pct}% infill · {s.walls} walls · supports {s.supports} · orientation {s.orientation}</p>
          <p className="text-slate-600">Per part: {Number(d.slice?.grams_total).toFixed(1)} g ({Number(d.slice?.grams_support ?? 0).toFixed(1)} g support) · {fmtTime(d.slice?.print_time_s)} · up to {d.slice?.max_per_plate ?? "?"} per plate</p>
          <div className="flex gap-2 pt-1">
            <button className="rounded-md bg-slate-900 px-3 py-1.5 text-white" onClick={() => download("sliced")}>Download sliced 3MF (for Bambu Studio)</button>
            <button className="rounded-md border border-slate-300 px-3 py-1.5" onClick={() => download("original")}>Original file</button>
          </div>
          <p className="text-xs text-slate-500">The sliced 3MF has the exact settings this order was priced with. Set quantity {d.spec?.quantity} in Bambu Studio (copy the plate object).</p>
        </Section>

        <Section title={`File check: ${warns.length ? `${warns.length} warning(s)` : "no warnings"}`}>
          {warns.length === 0 ? <p className="text-slate-600">Passed with no warnings.</p> : (
            <ul className="space-y-1">{warns.map((f) => (
              <li key={f.id}>
                <span className="font-mono text-xs">{f.code}</span>: {f.message}{" "}
                {d.accepted[f.id]
                  ? <span className="text-green-700">accepted {new Date(d.accepted[f.id].accepted_at).toLocaleString()}</span>
                  : <span className="text-red-700">not accepted</span>}
              </li>))}
            </ul>
          )}
        </Section>

        <Section title="Customer and payment">
          <p>{o.customers?.name ? `${o.customers.name} · ` : ""}<a className="text-blue-700 underline" href={`mailto:${o.customers?.email}`}>{o.customers?.email}</a>{o.customers?.phone ? ` · ${o.customers.phone}` : ""}</p>
          <table className="w-full"><tbody>
            {(d.quote.line_items as any[]).map((li) => (
              <tr key={li.kind}><td>{li.label}{li.qty > 1 && ` × ${li.qty}`}</td><td className="text-right tabular-nums">{dollars(li.total_cents)}</td></tr>))}
            <tr><td>Sales tax</td><td className="text-right tabular-nums">{dollars(pay?.tax_cents ?? 0)}</td></tr>
            <tr className="border-t font-semibold"><td>Paid</td><td className="text-right tabular-nums">{pay ? dollars(pay.amount_cents) : "not paid"}</td></tr>
            {pay?.refunded_cents > 0 && <tr className="text-red-700"><td>Refunded</td><td className="text-right tabular-nums">−{dollars(pay.refunded_cents)}</td></tr>}
          </tbody></table>
          {pay?.stripe_payment_intent_id && (
            <a className="text-xs text-blue-700 underline" target="_blank" rel="noreferrer"
               href={`https://dashboard.stripe.com/test/payments/${pay.stripe_payment_intent_id}`}>Open in Stripe (test mode)</a>
          )}
          <p className="text-xs text-slate-500">Terms v{o.terms_version} accepted {new Date(o.terms_accepted_at).toLocaleString()}</p>
        </Section>

        <Section title="Print attempts">
          {d.jobs.length === 0 ? <p className="text-slate-600">None yet.</p> : (
            <ul>{d.jobs.map((j) => (
              <li key={j.id}>#{j.attempt}: {j.status}
                {j.started_at && ` · started ${new Date(j.started_at).toLocaleString()}`}
                {j.finished_at && ` · finished ${new Date(j.finished_at).toLocaleString()}`}
                {j.actual_grams && ` · ${j.actual_grams} g`}
                {j.failure_category && ` · ${j.failure_category}: ${j.failure_reason}`}
              </li>))}
            </ul>
          )}
        </Section>

        <Section title="History and notes">
          <ul className="text-xs text-slate-600">
            {[...d.history.map((h) => ({ at: h.created_at, text: `${h.from_status ?? "—"} → ${h.to_status} (${h.actor_kind})${h.note ? `: ${h.note}` : ""}` })),
              ...d.notes.map((n) => ({ at: n.created_at, text: `📝 ${n.body}` }))]
              .sort((x, y) => x.at.localeCompare(y.at))
              .map((x, i) => <li key={i}>{new Date(x.at).toLocaleString()}: {x.text}</li>)}
          </ul>
          <div className="flex gap-2 pt-2">
            <input className="input" placeholder="Add a private note" value={newNote} onChange={(e) => setNewNote(e.target.value)} />
            <button className="rounded-md border border-slate-300 px-3" onClick={addNote} disabled={!newNote.trim()}>Save</button>
          </div>
        </Section>
      </div>

      <aside className="space-y-3">
        <div className="space-y-3 rounded-lg border border-slate-200 p-4">
          <h2 className="font-semibold">Next step</h2>
          {available.length === 0 ? <p className="text-sm text-slate-600">Nothing to do: this order is {o.status}.</p> : (
            <>
              <textarea className="input h-20" placeholder="Note or reason (required for hold, refuse and failed print; included in the customer's pickup/refusal email)"
                        value={note} onChange={(e) => setNote(e.target.value)} />
              {available.includes("failed") && (
                <select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>
                  <option value="">What caused the failure?</option>
                  {FAILURE_CATEGORIES.map((c) => <option key={c} value={c}>{c}{c === "file" ? " (customer's file)" : " (ours: reprint at our cost)"}</option>)}
                </select>
              )}
              {available.includes("printed") && (
                <input className="input" type="number" min="0" step="0.1" placeholder="Actual grams used (optional)"
                       value={grams} onChange={(e) => setGrams(e.target.value)} />
              )}
              <div className="flex flex-col gap-2">
                {available.map((k) => (
                  <button key={k} disabled={!!busy} onClick={() => act(k)}
                          className={`rounded-md px-3 py-2 text-sm font-medium disabled:opacity-50 ${
                            k === "refuse" || k === "failed" ? "border border-red-300 text-red-700"
                              : k === "hold" || k === "release" ? "border border-slate-300" : "bg-blue-600 text-white"}`}>
                    {busy === k ? "Working…" : ACTIONS[k].label}
                  </button>
                ))}
              </div>
            </>
          )}
          {msg && <p className={`text-sm ${msg.ok ? "text-green-700" : "text-red-700"}`}>{msg.text}</p>}
        </div>
        <p className="text-xs text-slate-500">Order flow: in review → approved → printing → printed → ready for pickup → completed. Refusing refunds the customer in full through Stripe.</p>
      </aside>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1 rounded-lg border border-slate-200 p-4 text-sm">
      <h2 className="font-semibold">{title}</h2>
      {children}
    </section>
  );
}

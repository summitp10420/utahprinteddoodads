"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { dollars, supabase } from "@/lib/browser";

const TABS: [string, string, string[]][] = [
  ["todo", "To do", ["paid", "in_review", "on_hold", "approved", "printing", "printed", "failed_print"]],
  ["ready", "Ready for pickup", ["ready_for_pickup"]],
  ["done", "Done", ["completed", "refunded", "refused", "canceled", "shipped"]],
  ["unpaid", "Unpaid", ["awaiting_payment", "expired"]],
];

const LABEL: Record<string, string> = {
  paid: "Paid", in_review: "Needs review", on_hold: "On hold", approved: "Approved · print it", printing: "Printing",
  printed: "Printed · mark ready", failed_print: "Failed print", ready_for_pickup: "Ready for pickup",
  completed: "Completed", refunded: "Refunded", refused: "Refused", canceled: "Canceled", shipped: "Shipped",
  awaiting_payment: "Awaiting payment", expired: "Expired",
};

type Row = {
  id: string; order_number: string; status: string; created_at: string; status_changed_at: string;
  needs_review_reason: string[];
  customers: { email: string | null; name: string | null } | null;
  quotes: { total_cents: number; uploads: { original_filename: string } | null; spec_selections: { quantity: number } | null } | null;
};

export default function AdminOrders() {
  const [tab, setTab] = useState("todo");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});

  const load = useCallback(async () => {
    const { data, error } = await supabase().from("orders")
      .select("id, order_number, status, created_at, status_changed_at, needs_review_reason, customers(email, name), quotes(total_cents, uploads(original_filename), spec_selections(quantity))")
      .order("created_at", { ascending: false }).limit(500);
    if (error) return;
    const all = (data ?? []) as unknown as Row[];
    setCounts(Object.fromEntries(TABS.map(([k, , st]) => [k, all.filter((r) => st.includes(r.status)).length])));
    setRows(all);
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const t = setInterval(load, 30_000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [load]);

  const statuses = TABS.find(([k]) => k === tab)![2];
  const shown = (rows ?? []).filter((r) => statuses.includes(r.status));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {TABS.map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)}
                  className={`rounded-full px-3 py-1 text-sm ${tab === k ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"}`}>
            {label} {counts[k] ? <span className="ml-1 opacity-70">{counts[k]}</span> : null}
          </button>
        ))}
      </div>
      {rows === null ? <p className="text-slate-500">Loading orders…</p> : shown.length === 0 ? (
        <p className="text-slate-500">Nothing here.</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500">
            <tr><th className="py-1">Order</th><th>Status</th><th>File</th><th>Customer</th><th className="pr-4 text-right">Total</th><th>Placed</th></tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className="border-t border-slate-100 align-top">
                <td className="py-2"><Link className="font-medium text-blue-700 underline" href={`/admin/orders/${r.id}`}>{r.order_number}</Link></td>
                <td>
                  {LABEL[r.status] ?? r.status}
                  {r.needs_review_reason?.length > 0 && r.status === "in_review" && (
                    <div className="text-xs text-amber-700">{r.needs_review_reason.join(", ")}</div>
                  )}
                </td>
                <td className="break-all">{r.quotes?.uploads?.original_filename} × {r.quotes?.spec_selections?.quantity ?? 1}</td>
                <td className="break-all">{r.customers?.name ? `${r.customers.name} · ` : ""}{r.customers?.email}</td>
                <td className="pr-4 text-right tabular-nums">{dollars(r.quotes?.total_cents ?? 0)}</td>
                <td className="whitespace-nowrap text-xs text-slate-500">{new Date(r.created_at).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="text-xs text-slate-500">Totals are before tax. Refreshes every 30 seconds.</p>
    </div>
  );
}

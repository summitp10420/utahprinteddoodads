"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { adminApi, dollars, supabase } from "@/lib/browser";
import { formatDuration, machineRateCentsPerHour, priceQuote, pricingConfigFrom, type PricingConfig } from "@/lib/pricing";
import { EDITABLE } from "@/lib/settings";

type Material = { id: string; brand_line: string; color_name: string; color_hex: string; in_stock: boolean; cost_per_g_cents: number };

// Sample parts for the live price preview.
const SAMPLES = [
  { label: "Small part", grams: 10, seconds: 30 * 60, qty: 1 },
  { label: "Medium part", grams: 50, seconds: 3 * 3600, qty: 1 },
  { label: "Medium part × 5", grams: 50, seconds: 3 * 3600, qty: 5 },
];

export default function AdminSettings() {
  const [current, setCurrent] = useState<Record<string, { value: unknown; version: number }>>({});
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [materials, setMaterials] = useState<Material[]>([]);
  const [addr, setAddr] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const sb = supabase();
    const [{ data: cfg }, { data: mats }, { data: loc }] = await Promise.all([
      sb.from("config").select("key, value, version").eq("is_current", true),
      sb.from("materials").select("id, brand_line, color_name, color_hex, in_stock, cost_per_g_cents").order("display_order"),
      sb.from("locations").select("address").eq("is_pickup_point", true).limit(1).maybeSingle(),
    ]);
    setCurrent(Object.fromEntries((cfg ?? []).map((r) => [r.key, { value: r.value, version: r.version }])));
    setMaterials((mats as Material[]) ?? []);
    setAddr((loc?.address as Record<string, string>) ?? {});
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  const value = (k: string) => edits[k] ?? String(current[k]?.value ?? "");

  // Preview uses the values in the boxes (saved or not).
  const preview = useMemo(() => {
    try {
      const rows: Record<string, unknown> = Object.fromEntries(Object.entries(current).map(([k, v]) => [k, v.value]));
      for (const [k, v] of Object.entries(edits)) rows[k] = Number(v);
      const cfg: PricingConfig = pricingConfigFrom(rows);
      const cost = Number(materials.find((m) => m.in_stock)?.cost_per_g_cents ?? 2);
      return {
        rate: machineRateCentsPerHour(cfg),
        rows: SAMPLES.map((s) => ({ ...s, price: priceQuote({ gramsTotal: s.grams, printTimeS: s.seconds, quantity: s.qty,
                                                               materialCostPerGCents: cost, materialLabel: "" }, cfg) })),
      };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "invalid" };
    }
  }, [current, edits, materials]);

  async function save(key: string) {
    try {
      const r = await adminApi<{ unchanged?: boolean; version?: number }>("/api/admin/config", { key, value: Number(value(key)) });
      setMsg({ ok: true, text: r.unchanged ? `${key} unchanged` : `${key} saved (version ${r.version}). New quotes use it; existing quotes keep their prices.` });
      setEdits((e) => { const n = { ...e }; delete n[key]; return n; });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Save failed" });
    }
  }

  async function material(id: string, fields: Partial<Material>) {
    try {
      await adminApi(`/api/admin/materials/${id}`, fields);
      setMsg({ ok: true, text: "Material updated." });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Update failed" });
    }
  }

  async function saveAddress(e: React.FormEvent) {
    e.preventDefault();
    try {
      await adminApi("/api/admin/location", addr);
      setMsg({ ok: true, text: "Pickup address saved (used for sales tax and pickup emails)." });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Save failed" });
    }
  }

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_360px]">
      <div className="space-y-6">
        {msg && <p className={`rounded-md px-3 py-2 text-sm ${msg.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"}`}>{msg.text}</p>}
        <section className="space-y-2">
          <h2 className="font-semibold">Prices and limits</h2>
          <p className="text-xs text-slate-500">Each save creates a new version; old quotes keep the rates they were made with. Money is in cents (500 = $5.00).</p>
          <table className="w-full text-sm">
            <tbody>
              {Object.entries(EDITABLE).map(([k, rule]) => (
                <tr key={k} className="border-t border-slate-100">
                  <td className="py-1.5 pr-2">{rule.label}<div className="font-mono text-xs text-slate-400">{k} · v{current[k]?.version ?? "–"}</div></td>
                  <td className="w-32"><input className="input" inputMode="decimal" value={value(k)}
                                              onChange={(e) => setEdits((x) => ({ ...x, [k]: e.target.value }))} /></td>
                  <td className="w-16 pl-2">
                    {edits[k] !== undefined && <button className="rounded bg-blue-600 px-2 py-1 text-xs text-white" onClick={() => save(k)}>Save</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="space-y-2">
          <h2 className="font-semibold">Materials</h2>
          <table className="w-full text-sm"><tbody>
            {materials.map((m) => (
              <tr key={m.id} className="border-t border-slate-100">
                <td className="py-1.5"><span className="mr-2 inline-block h-3 w-3 rounded-full border align-middle" style={{ background: m.color_hex }} />{m.brand_line} · {m.color_name}</td>
                <td className="w-40">
                  <label className="text-xs text-slate-500">cents/g{" "}
                    <input className="input inline w-20" defaultValue={m.cost_per_g_cents}
                           onBlur={(e) => Number(e.target.value) !== Number(m.cost_per_g_cents) && material(m.id, { cost_per_g_cents: Number(e.target.value) })} />
                  </label>
                </td>
                <td className="w-32 text-right">
                  <button onClick={() => material(m.id, { in_stock: !m.in_stock })}
                          className={`rounded px-2 py-1 text-xs ${m.in_stock ? "bg-green-100 text-green-800" : "bg-slate-200 text-slate-600"}`}>
                    {m.in_stock ? "In stock" : "Out of stock"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody></table>
          <p className="text-xs text-slate-500">Out-of-stock materials disappear from the quote form. Adding new materials or colors needs a matching Bambu filament profile: ask Claude.</p>
        </section>

        <form onSubmit={saveAddress} className="space-y-2">
          <h2 className="font-semibold">Pickup address</h2>
          <p className="text-xs text-slate-500">Used for Stripe Tax and in the &quot;ready for pickup&quot; email. {addr.note && <strong className="text-amber-700">{addr.note}</strong>}</p>
          <input className="input" placeholder="Street" value={addr.line1 ?? ""} onChange={(e) => setAddr({ ...addr, line1: e.target.value })} />
          <input className="input" placeholder="Unit / suite (optional)" value={addr.line2 ?? ""} onChange={(e) => setAddr({ ...addr, line2: e.target.value })} />
          <div className="grid grid-cols-3 gap-2">
            <input className="input" placeholder="City" value={addr.city ?? ""} onChange={(e) => setAddr({ ...addr, city: e.target.value })} />
            <input className="input" placeholder="State" value={addr.state ?? ""} onChange={(e) => setAddr({ ...addr, state: e.target.value })} />
            <input className="input" placeholder="ZIP" value={addr.postal_code ?? ""} onChange={(e) => setAddr({ ...addr, postal_code: e.target.value })} />
          </div>
          <button className="rounded-md bg-slate-900 px-3 py-1.5 text-sm text-white">Save address</button>
        </form>
      </div>

      <aside className="space-y-2 rounded-lg border border-slate-200 p-4 text-sm lg:sticky lg:top-4 lg:self-start">
        <h2 className="font-semibold">Price preview</h2>
        {"error" in preview ? <p className="text-red-700">{preview.error}</p> : (
          <>
            <p className="text-xs text-slate-500">With the values on the left (saved or not). Machine rate {dollars(Math.round(preview.rate!))}/hour.</p>
            {preview.rows!.map((r) => (
              <div key={r.label} className="border-t border-slate-100 pt-2">
                <div className="flex justify-between"><span>{r.label}</span><strong>{dollars(r.price.totalCents)}</strong></div>
                <div className="text-xs text-slate-500">{r.grams} g · {formatDuration(r.seconds)} each
                  {r.price.minimumAdjustmentCents > 0 && ` · includes ${dollars(r.price.minimumAdjustmentCents)} minimum top-up`}</div>
              </div>
            ))}
          </>
        )}
      </aside>
    </div>
  );
}

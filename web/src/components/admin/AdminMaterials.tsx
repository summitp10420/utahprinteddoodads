"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { adminApi, supabase } from "@/lib/browser";
import { ECONOMY_MATERIAL_KEY, economyMaterial } from "@/lib/settings";

type Material = {
  id: string; type: string; brand_line: string; color_name: string; color_hex: string; cost_per_g_cents: number;
  in_stock: boolean; retired: boolean; verified_at: string | null; verify_error: string | null;
  abrasive: boolean; needs_drying: boolean; ams_compatible: boolean; display_order: number;
};
type Profile = { name: string; filament_type: string | null; vendor: string | null; cost_per_kg: number | null; is_support: boolean };

// Suggested flags by filament type (editable before saving).
function suggestFlags(type: string) {
  const t = type.toUpperCase();
  return {
    abrasive: /CF|GF/.test(t),
    ams_compatible: !/TPU/.test(t),
    needs_drying: /^(PA|PC|PPA|PPS|TPU|PVA)/.test(t) || /PA|PC/.test(t.split("-")[0]),
  };
}

const status = (m: Material) =>
  m.retired ? { text: "Retired", cls: "bg-slate-200 text-slate-600" }
    : m.verify_error ? { text: "Failed test slice", cls: "bg-red-100 text-red-800" }
    : !m.verified_at ? { text: "Verifying…", cls: "bg-amber-100 text-amber-800" }
    : m.in_stock ? { text: "In stock", cls: "bg-green-100 text-green-800" }
    : { text: "Out of stock", cls: "bg-slate-200 text-slate-700" };

export default function AdminMaterials() {
  const [materials, setMaterials] = useState<Material[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  const [chosenEconomy, setChosenEconomy] = useState<unknown>(null);
  const [form, setForm] = useState({ profile_name: "", color_name: "", color_hex: "#3B82F6", cost_per_g_cents: "",
                                     abrasive: false, needs_drying: false, ams_compatible: true });

  const load = useCallback(async () => {
    const sb = supabase();
    const [{ data: m }, { data: p }, { data: eco }] = await Promise.all([
      sb.from("materials").select("*").order("display_order").order("brand_line").order("color_name"),
      sb.from("filament_profiles_available").select("name, filament_type, vendor, cost_per_kg, is_support").order("filament_type").order("name"),
      sb.from("config").select("value").eq("key", ECONOMY_MATERIAL_KEY).eq("is_current", true).maybeSingle(),
    ]);
    setChosenEconomy(eco?.value ?? null);
    setMaterials((m as Material[]) ?? []);
    setProfiles(((p as Profile[]) ?? []).filter((x) => !x.is_support));
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const t = setInterval(load, 5000); // pick up test-slice results
    return () => { clearTimeout(first); clearInterval(t); };
  }, [load]);

  const active = materials.filter((m) => !m.retired);
  const retired = materials.filter((m) => m.retired);
  const offered = active.filter((m) => m.in_stock && m.verified_at && !m.verify_error);
  const economy = economyMaterial(offered, chosenEconomy);
  const economyAuto = !chosenEconomy || economy?.id !== chosenEconomy;
  const byType = useMemo(() => {
    const g: Record<string, Profile[]> = {};
    for (const p of profiles) (g[p.filament_type ?? "Other"] ??= []).push(p);
    return g;
  }, [profiles]);
  const chosen = profiles.find((p) => p.name === form.profile_name);

  async function update(id: string, fields: Record<string, unknown>, done: string) {
    try {
      await adminApi(`/api/admin/materials/${id}`, fields);
      setMsg({ ok: true, text: done });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Update failed" });
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    try {
      await adminApi("/api/admin/materials", { ...form, cost_per_g_cents: Number(form.cost_per_g_cents) });
      setMsg({ ok: true, text: `Added. The worker is test-slicing it now; it appears to customers once that passes (usually under a minute).` });
      setForm({ ...form, color_name: "" });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Could not add" });
    }
  }

  function pickProfile(name: string) {
    const p = profiles.find((x) => x.name === name);
    setForm({ ...form, profile_name: name, ...suggestFlags(p?.filament_type ?? ""),
              cost_per_g_cents: p?.cost_per_kg ? (p.cost_per_kg / 10).toFixed(2) : form.cost_per_g_cents });
  }

  return (
    <div className="space-y-8 text-sm">
      {msg && <p className={`rounded-md px-3 py-2 ${msg.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"}`}>{msg.text}</p>}

      <section className="space-y-2">
        <h2 className="font-semibold">Materials we offer</h2>
        <p className="text-xs text-slate-500">
          Customers see materials that are <strong>in stock</strong> and passed their test slice. Economy quotes start in
          {economy ? <> <strong>{economy.brand_line} · {economy.color_name}</strong></> : " the cheapest one"}
          {economyAuto ? " (automatic: the cheapest offered)" : " (your choice)"}; change it in <a className="text-blue-700 underline" href="/admin/settings">Prices &amp; settings</a>. Price = grams × cost per gram × waste × markup, so pricier filament costs more to print.
        </p>
        <table className="w-full">
          <thead className="text-left text-xs text-slate-500"><tr><th className="py-1">Material</th><th>Status</th><th>Cost (¢/g)</th><th>Flags</th><th></th></tr></thead>
          <tbody>
            {active.map((m) => {
              const st = status(m);
              return (
                <tr key={m.id} className="border-t border-slate-100 align-top">
                  <td className="py-2">
                    <span className="mr-2 inline-block h-3 w-3 rounded-full border align-middle" style={{ background: m.color_hex }} />
                    {m.brand_line} · <strong>{m.color_name}</strong>
                    <span className="ml-1 text-xs text-slate-500">{m.type}</span>
                    {economy?.id === m.id && <span className="ml-2 rounded bg-blue-100 px-1.5 text-xs text-blue-800">Economy</span>}
                    {m.verify_error && <div className="max-w-md text-xs text-red-700">{m.verify_error}</div>}
                  </td>
                  <td><span className={`rounded px-2 py-0.5 text-xs ${st.cls}`}>{st.text}</span></td>
                  <td>
                    <input className="input w-20" defaultValue={m.cost_per_g_cents} key={`${m.id}-${m.cost_per_g_cents}`}
                           onBlur={(e) => Number(e.target.value) !== Number(m.cost_per_g_cents) &&
                             update(m.id, { cost_per_g_cents: Number(e.target.value) }, "Cost updated.")} />
                    <div className="text-xs text-slate-400">${(Number(m.cost_per_g_cents) * 10).toFixed(2)}/kg</div>
                  </td>
                  <td className="text-xs text-slate-600">
                    {[m.abrasive && "abrasive", m.needs_drying && "dry first", !m.ams_compatible && "no AMS"].filter(Boolean).join(", ") || "—"}
                  </td>
                  <td className="space-x-1 whitespace-nowrap text-right">
                    {m.verified_at && !m.verify_error && (
                      <button className="rounded border border-slate-300 px-2 py-1 text-xs"
                              onClick={() => update(m.id, { in_stock: !m.in_stock }, m.in_stock ? "Marked out of stock." : "Back in stock.")}>
                        {m.in_stock ? "Out of stock" : "In stock"}
                      </button>
                    )}
                    {m.verify_error && (
                      <button className="rounded border border-slate-300 px-2 py-1 text-xs" onClick={() => update(m.id, { reverify: true }, "Test slice queued.")}>Retry test</button>
                    )}
                    <button className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-600"
                            onClick={() => window.confirm(`Retire ${m.brand_line} · ${m.color_name}? Customers won't see it; past orders keep it.`) &&
                              update(m.id, { retired: true }, "Retired.")}>Retire</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <form onSubmit={add} className="space-y-3 rounded-lg border border-slate-200 p-4">
        <h2 className="font-semibold">Add a material or color</h2>
        <label className="block space-y-1">
          <span className="text-slate-600">Bambu filament profile (what the printer uses: temperatures, speeds)</span>
          <select className="input" required value={form.profile_name} onChange={(e) => pickProfile(e.target.value)}>
            <option value="">Choose a profile…</option>
            {Object.entries(byType).map(([type, list]) => (
              <optgroup key={type} label={type}>
                {list.map((p) => <option key={p.name} value={p.name}>{p.name.replace(/ @BBL X2D.*$/, "")}{p.vendor && p.vendor !== "Bambu Lab" ? ` (${p.vendor})` : ""}</option>)}
              </optgroup>
            ))}
          </select>
          <span className="text-xs text-slate-500">
            {profiles.length ? `${profiles.length} profiles your printer supports (reported by the desktop worker).` : "No profiles yet: start the desktop worker."}
            {" "}Several colors can share one profile (e.g. PLA Basic Black and White).
          </span>
        </label>
        <div className="grid grid-cols-[1fr_auto_auto] gap-3">
          <label className="space-y-1"><span className="text-slate-600">Color name</span>
            <input className="input" required placeholder="e.g. Jade White" value={form.color_name} onChange={(e) => setForm({ ...form, color_name: e.target.value })} /></label>
          <label className="space-y-1"><span className="text-slate-600">Swatch</span>
            <input type="color" className="block h-9 w-14 rounded border border-slate-300" value={form.color_hex} onChange={(e) => setForm({ ...form, color_hex: e.target.value })} /></label>
          <label className="space-y-1"><span className="text-slate-600">Your cost (¢/g)</span>
            <input className="input w-24" required inputMode="decimal" value={form.cost_per_g_cents} onChange={(e) => setForm({ ...form, cost_per_g_cents: e.target.value })} /></label>
        </div>
        <p className="text-xs text-slate-500">
          ¢ per gram = $ per kg ÷ 10 (a $25/kg spool = 2.5¢/g).
          {chosen?.cost_per_kg ? ` Bambu's list price for this profile: $${chosen.cost_per_kg}/kg ≈ ${(chosen.cost_per_kg / 10).toFixed(2)}¢/g.` : ""}
        </p>
        <div className="flex flex-wrap gap-4 text-xs">
          <label><input type="checkbox" checked={form.abrasive} onChange={(e) => setForm({ ...form, abrasive: e.target.checked })} /> Abrasive (needs hardened nozzle)</label>
          <label><input type="checkbox" checked={form.needs_drying} onChange={(e) => setForm({ ...form, needs_drying: e.target.checked })} /> Needs drying</label>
          <label><input type="checkbox" checked={form.ams_compatible} onChange={(e) => setForm({ ...form, ams_compatible: e.target.checked })} /> Works in the AMS</label>
        </div>
        <button className="rounded-md bg-blue-600 px-4 py-2 text-white">Add and test-slice</button>
        <p className="text-xs text-slate-500">The worker slices a 20 mm cube with this profile on your build plate (Prices & settings). If Bambu refuses it (e.g. PETG on the Cool Plate), it&apos;s marked failed with the reason and stays hidden.</p>
      </form>

      <section className="space-y-2">
        <button className="text-xs text-slate-600 underline" onClick={() => setShowRetired(!showRetired)}>
          {showRetired ? "Hide" : "Show"} retired materials ({retired.length})
        </button>
        {showRetired && (
          <ul className="space-y-1">
            {retired.map((m) => (
              <li key={m.id}>
                <span className="mr-2 inline-block h-3 w-3 rounded-full border align-middle" style={{ background: m.color_hex }} />
                {m.brand_line} · {m.color_name}{" "}
                <button className="ml-2 rounded border border-slate-300 px-2 py-0.5 text-xs" onClick={() => update(m.id, { retired: false }, "Restored.")}>Restore</button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-slate-500">Materials are never deleted, because past quotes and orders refer to them. Retiring hides them everywhere except order history.</p>
      </section>
    </div>
  );
}

"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import ModelViewer from "@/components/ModelViewer";
import { accessToken, api, dollars, supabase } from "@/lib/browser";

const SLICE_COLS = "id, spec_selection_id, status, grams_total, grams_model, grams_support, print_time_s, max_per_plate, bbox_mm, settings_used, slicer_warnings, error, created_at";
const UNIT_CODES = ["units_suspect_inches", "units_suspect_micrometers"];
const PRESETS: [string, string][] = [
  ["economy", "0.24 mm · Draft (fastest, cheapest)"],
  ["standard_020", "0.20 mm · Standard"],
  ["fine_012", "0.12 mm · Fine (smoothest, slowest)"],
];

type Finding = { id: string; code: string; severity: "warn" | "reject"; message: string; details: Record<string, unknown>; requires_acceptance: boolean };
type Upload = { id: string; original_filename: string; file_type: string; status: string; scale_applied: number; original_units_guess: string | null; bbox_mm: number[] | null; storage_path: string };
type Spec = { id: string; material_id: string; layer_preset: string; infill_pct: number; wall_count: number; supports: string; orientation: string; quantity: number; is_economy_default: boolean };
type Slice = { id: string; spec_selection_id: string; status: string; grams_total: number | null; grams_support: number | null; print_time_s: number | null; max_per_plate: number | null; settings_used: Record<string, unknown>; error: string | null };
type Material = { id: string; brand_line: string; color_name: string; color_hex: string };
type Quote = { id: string; line_items: { kind: string; label: string; qty: number; unit_cents: number; total_cents: number }[]; total_cents: number; expires_at: string };
type Form = Omit<Spec, "id" | "is_economy_default">;

const fmtTime = (s: number) => {
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

export default function UploadView({ id }: { id: string }) {
  const [upload, setUpload] = useState<Upload | null | undefined>(undefined);
  const [findings, setFindings] = useState<Finding[]>([]);
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [specs, setSpecs] = useState<Spec[]>([]);
  const [slices, setSlices] = useState<Slice[]>([]);
  const [materials, setMaterials] = useState<Material[]>([]);
  const [model, setModel] = useState<ArrayBuffer | null>(null);
  const [chosenSpecId, setSpecId] = useState<string | null>(null);
  const [editedForm, setForm] = useState<Form | null>(null);
  const [quote, setQuote] = useState<(Quote & { specId: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const quoting = useRef<string | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async () => {
    await accessToken();
    const sb = supabase();
    const [u, f, a, s, sl] = await Promise.all([
      sb.from("uploads").select("id, original_filename, file_type, status, scale_applied, original_units_guess, bbox_mm, storage_path").eq("id", id).maybeSingle(),
      sb.from("filter_results").select("id, outcome, filter_findings(id, code, severity, message, details, requires_acceptance)")
        .eq("upload_id", id).order("ran_at", { ascending: false }).limit(1).maybeSingle(),
      sb.from("finding_acceptances").select("filter_finding_id"),
      sb.from("spec_selections").select("*").eq("upload_id", id).order("created_at"),
      sb.from("slice_results").select(SLICE_COLS).eq("upload_id", id).order("created_at"),
    ]);
    setUpload((u.data as Upload) ?? null);
    setFindings(((f.data?.filter_findings as Finding[]) ?? []));
    setAccepted(new Set((a.data ?? []).map((r) => r.filter_finding_id as string)));
    setSpecs((s.data as Spec[]) ?? []);
    setSlices((sl.data as Slice[]) ?? []);
  }, [id]);

  // Poll every 3 s; load materials and the model once.
  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const t = setInterval(refresh, 3000);
    supabase().from("materials").select("id, brand_line, color_name, color_hex").order("display_order")
      .then(({ data }) => setMaterials((data as Material[]) ?? []));
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [refresh]);

  useEffect(() => {
    if (!upload || model) return;
    supabase().storage.from("uploads").download(upload.storage_path)
      .then(({ data }) => data?.arrayBuffer().then(setModel));
  }, [upload, model]);

  // Start from the Economy spec the worker created, until the customer changes something.
  const defaultSpec = specs.find((s) => s.is_economy_default) ?? specs[0];
  const specId = chosenSpecId ?? defaultSpec?.id ?? null;
  const form: Form | null = editedForm ?? (defaultSpec ? {
    material_id: defaultSpec.material_id, layer_preset: defaultSpec.layer_preset, infill_pct: defaultSpec.infill_pct,
    wall_count: defaultSpec.wall_count, supports: defaultSpec.supports, orientation: defaultSpec.orientation,
    quantity: defaultSpec.quantity,
  } : null);

  const slice = slices.filter((s) => s.spec_selection_id === specId).at(-1);

  // Price the slice once it's ready.
  useEffect(() => {
    if (!specId || slice?.status !== "succeeded" || quote?.specId === specId || quoting.current === specId) return;
    quoting.current = specId;
    api<{ quote: Quote }>("/api/quotes", { spec_selection_id: specId })
      .then((r) => setQuote({ ...r.quote, specId }))
      .catch((e) => setError(e.message))
      .finally(() => { quoting.current = null; });
  }, [specId, slice?.status, quote?.specId]);

  function change(patch: Partial<Form>) {
    if (!form) return;
    const next = { ...form, ...patch };
    setForm(next);
    setError(null);
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(async () => {
      setSaving(true);
      try {
        const r = await api<{ spec_selection_id: string }>(`/api/uploads/${id}/specs`, next);
        setQuote(null);
        setSpecId(r.spec_selection_id);
        refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not update settings");
      } finally {
        setSaving(false);
      }
    }, 700);
  }

  async function answerUnits(answer: "rescale" | "keep") {
    try {
      await api(`/api/uploads/${id}/units`, { answer });
      setSpecId(null);
      setForm(null);
      setQuote(null);
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save your answer");
    }
  }

  async function accept(findingId: string) {
    try {
      await api(`/api/uploads/${id}/accept`, { finding_ids: [findingId] });
      setAccepted((s) => new Set(s).add(findingId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not record that");
    }
  }

  if (upload === undefined) return <p className="text-slate-500">Loading…</p>;
  if (upload === null) {
    return (
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold">Quote not found</h1>
        <p className="text-slate-600">Quotes can only be opened in the browser they were created in. <Link className="text-blue-600 underline" href="/">Upload a file</Link>.</p>
      </div>
    );
  }

  const st = upload.status;
  const unitFinding = findings.find((f) => UNIT_CODES.includes(f.code));
  const rejects = findings.filter((f) => f.severity === "reject");
  const warns = findings.filter((f) => f.severity === "warn" && f.requires_acceptance && !UNIT_CODES.includes(f.code));
  const allAccepted = warns.every((w) => accepted.has(w.id));
  const calculating = saving || !slice || ["queued", "running"].includes(slice.status) || (slice.status === "succeeded" && quote?.specId !== specId);
  // Copies per plate depend on the current settings (supports change Bambu's spacing, KNOWN_BUGS KB-14).
  const lastKnownMax = slices.filter((s) => s.status === "succeeded" && s.max_per_plate).at(-1)?.max_per_plate ?? 1;
  const maxQty = (slice?.status === "succeeded" ? slice.max_per_plate : null) ?? lastKnownMax;
  const su = slice?.settings_used ?? {};

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_380px]">
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold break-all">{upload.original_filename}</h1>
          {upload.bbox_mm && (
            <p className="text-sm text-slate-600">
              {upload.bbox_mm.map((d) => Number(d).toFixed(1)).join(" × ")} mm
              {Number(upload.scale_applied) !== 1 && ` (scaled ×${upload.scale_applied} at your request)`}
            </p>
          )}
        </div>
        <ModelViewer data={model} fileType={upload.file_type} height={360} />

        {["uploaded", "filtering"].includes(st) && <Status text="Checking your file for printing problems…" />}

        {st === "awaiting_acceptance" && unitFinding && (
          <section className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4">
            <h2 className="font-semibold">Check the size</h2>
            <p className="text-sm">{unitFinding.message}</p>
            <div className="flex flex-wrap gap-2">
              <button onClick={() => answerUnits("rescale")} className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white">
                Yes, scale it ×{String(unitFinding.details.suggested_scale)}
              </button>
              <button onClick={() => answerUnits("keep")} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">
                No, the size is right
              </button>
            </div>
          </section>
        )}

        {st === "rejected" && (
          <section className="space-y-2 rounded-lg border border-red-300 bg-red-50 p-4">
            <h2 className="font-semibold text-red-900">We can&apos;t print this file</h2>
            <ul className="list-disc pl-5 text-sm text-red-900">{rejects.map((r) => <li key={r.id}>{r.message}</li>)}</ul>
            <Link href="/" className="inline-block text-sm text-blue-700 underline">Upload a different file</Link>
          </section>
        )}

        {warns.length > 0 && st !== "rejected" && (
          <section className="space-y-2">
            <h2 className="font-semibold">Things to know before you order</h2>
            {warns.map((w) => (
              <label key={w.id} className="flex gap-3 rounded-md border border-slate-200 p-3 text-sm">
                <input type="checkbox" className="mt-1" checked={accepted.has(w.id)} disabled={accepted.has(w.id)}
                       onChange={() => accept(w.id)} />
                <span>{w.message} <strong className="whitespace-nowrap">I accept.</strong></span>
              </label>
            ))}
          </section>
        )}
      </div>

      <aside className="space-y-6">
        {form && (
          <section className="space-y-3 rounded-lg border border-slate-200 p-4">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">Print settings</h2>
              {specs.find((s) => s.id === specId)?.is_economy_default && (
                <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600">Economy defaults</span>
              )}
            </div>
            <Field label="Material">
              <select className="input" value={form.material_id} onChange={(e) => change({ material_id: e.target.value })}>
                {materials.map((m) => <option key={m.id} value={m.id}>{m.brand_line} · {m.color_name}</option>)}
              </select>
            </Field>
            <Field label="Layer height">
              <select className="input" value={form.layer_preset === "draft_024" ? "economy" : form.layer_preset}
                      onChange={(e) => change({ layer_preset: e.target.value })}>
                {PRESETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={`Infill ${form.infill_pct}%`}>
                <input type="range" min={0} max={100} step={5} value={form.infill_pct}
                       onChange={(e) => change({ infill_pct: Number(e.target.value) })} />
              </Field>
              <Field label="Walls">
                <select className="input" value={form.wall_count} onChange={(e) => change({ wall_count: Number(e.target.value) })}>
                  {[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Supports">
              <select className="input" value={form.supports} onChange={(e) => change({ supports: e.target.value })}>
                <option value="auto">Automatic (normal)</option>
                <option value="tree">Tree (less material, easier removal)</option>
                <option value="none">None</option>
              </select>
            </Field>
            <Field label="Orientation">
              <select className="input" value={form.orientation} onChange={(e) => change({ orientation: e.target.value })}>
                <option value="as_uploaded">As uploaded</option>
                <option value="auto">Let the slicer choose (fewer supports)</option>
              </select>
            </Field>
            <Field label={`Quantity (up to ${maxQty} per plate)`}>
              <input className="input" type="number" min={1} max={maxQty} value={form.quantity}
                     onChange={(e) => change({ quantity: Math.max(1, Math.min(maxQty, Math.round(Number(e.target.value) || 1))) })} />
            </Field>
            {upload.file_type === "3mf" && (
              <p className="text-xs text-slate-500">3MF files are quoted with the settings you choose here, not the ones saved in the file.</p>
            )}
          </section>
        )}

        {["ready_to_slice", "slicing", "sliced", "slice_failed"].includes(st) && (
          <section className="space-y-3 rounded-lg border border-slate-200 p-4" data-testid="quote">
            <h2 className="font-semibold">Your quote</h2>
            {slice?.status === "failed" ? (
              <p className="text-sm text-red-800">We couldn&apos;t slice the model with these settings. Try different settings, or contact us. ({slice.error})</p>
            ) : calculating || !quote ? (
              <Status text="Recalculating… (usually 20–90 seconds)" />
            ) : (
              <>
                <table className="w-full text-sm">
                  <tbody>
                    {quote.line_items.map((li) => (
                      <tr key={li.kind} className="align-top">
                        <td className="py-1 pr-2">{li.label}{li.qty > 1 && <span className="text-slate-500"> × {li.qty}</span>}</td>
                        <td className="py-1 text-right tabular-nums">{dollars(li.total_cents)}</td>
                      </tr>
                    ))}
                    <tr className="border-t border-slate-200 font-semibold">
                      <td className="pt-2">Total before tax</td>
                      <td className="pt-2 text-right tabular-nums" data-testid="total">{dollars(quote.total_cents)}</td>
                    </tr>
                  </tbody>
                </table>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-600">
                  <dt>Per part</dt><dd>{Number(slice?.grams_total).toFixed(1)} g · {fmtTime(slice?.print_time_s ?? 0)}</dd>
                  {Number(slice?.grams_support) > 0 && (<><dt>Supports</dt><dd>{Number(slice?.grams_support).toFixed(1)} g</dd></>)}
                  <dt>Profile</dt><dd>{String(su.process ?? "")}</dd>
                  <dt>Material</dt><dd>{String(su.material ?? "")}</dd>
                  <dt>Printer</dt><dd>Bambu Lab X2D</dd>
                </dl>
                <p className="text-xs text-slate-500">
                  Sales tax is added at checkout. Quote valid until {new Date(quote.expires_at).toLocaleDateString()}. Local pickup in Salt Lake City.
                </p>
                <button disabled className="w-full rounded-lg bg-slate-300 px-4 py-3 font-medium text-white" title="Coming in the next build">
                  Checkout (coming soon)
                </button>
                {!allAccepted && <p className="text-xs text-amber-700">Please review and accept the notes on the left before ordering.</p>}
              </>
            )}
          </section>
        )}
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      </aside>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1 text-sm">
      <span className="text-slate-600">{label}</span>
      <div>{children}</div>
    </label>
  );
}

function Status({ text }: { text: string }) {
  return (
    <p className="flex items-center gap-2 text-sm text-slate-600">
      <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
      {text}
    </p>
  );
}

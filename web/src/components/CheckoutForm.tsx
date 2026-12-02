"use client";
import { useEffect, useState } from "react";
import { api, supabase } from "@/lib/browser";

export default function CheckoutForm({ quoteId, disabled }: { quoteId: string; disabled: boolean }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [terms, setTerms] = useState(false);
  const [termsVersion, setTermsVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase().from("terms_versions").select("version").lte("effective_at", new Date().toISOString())
      .order("effective_at", { ascending: false }).limit(1).maybeSingle()
      .then(({ data }) => setTermsVersion(data?.version ?? null));
  }, []);

  async function pay(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { url } = await api<{ url: string }>("/api/checkout", {
        quote_id: quoteId, email, name, terms_version: termsVersion, accept_terms: terms,
      });
      window.location.assign(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Checkout failed");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={pay} className="space-y-2 border-t border-slate-200 pt-3">
      <input className="input" type="email" required placeholder="Email for your receipt and order updates"
             value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" data-testid="email" />
      <input className="input" type="text" placeholder="Name (optional)" value={name}
             onChange={(e) => setName(e.target.value)} autoComplete="name" />
      <label className="flex gap-2 text-xs text-slate-600">
        <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} data-testid="terms" />
        <span>I accept the <a href="/terms" target="_blank" className="text-blue-600 underline">terms of service</a>{termsVersion && ` (v${termsVersion})`}.</span>
      </label>
      <button type="submit" disabled={disabled || busy || !terms || !termsVersion}
              className="w-full rounded-lg bg-blue-600 px-4 py-3 font-medium text-white disabled:cursor-not-allowed disabled:bg-slate-300">
        {busy ? "Opening secure checkout…" : "Checkout with Stripe"}
      </button>
      <p className="text-xs text-slate-500">Test mode: use card 4242 4242 4242 4242, any future date, any CVC. No real charge.</p>
      {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
    </form>
  );
}

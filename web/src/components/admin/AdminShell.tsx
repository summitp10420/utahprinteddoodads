"use client";
// Gate + navigation for /admin. Data is protected by RLS and server checks; this only decides
// what to show. /admin/auth (the sign-in link landing page) is always shown.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/browser";

type Who = { state: "loading" } | { state: "admin"; email: string } | { state: "other" };

export default function AdminShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [who, setWho] = useState<Who>({ state: "loading" });

  useEffect(() => {
    const read = () => supabase().auth.getSession().then(({ data }) => {
      const u = data.session?.user;
      setWho(u?.app_metadata?.role === "admin" ? { state: "admin", email: u.email ?? "" } : { state: "other" });
    });
    read();
    const { data: sub } = supabase().auth.onAuthStateChange(() => { read(); });
    return () => sub.subscription.unsubscribe();
  }, []);

  if (path?.startsWith("/admin/auth")) return <>{children}</>;
  if (who.state === "loading") return <p className="text-slate-500">Loading…</p>;
  if (who.state === "other") return <AdminLogin />;

  const nav = [["/admin", "Orders"], ["/admin/materials", "Materials"], ["/admin/settings", "Prices & settings"], ["/admin/worker", "Worker"]];
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-4 border-b border-slate-200 pb-3 text-sm">
        <strong className="mr-2">Admin</strong>
        {nav.map(([href, label]) => (
          <Link key={href} href={href}
                className={(href === "/admin" ? path === "/admin" || path?.startsWith("/admin/orders") : path?.startsWith(href))
                  ? "font-semibold text-blue-700" : "text-slate-600 hover:text-slate-900"}>
            {label}
          </Link>
        ))}
        <span className="ml-auto text-xs text-slate-500">{who.email}</span>
        <button className="text-xs text-slate-500 underline" onClick={() => supabase().auth.signOut()}>Sign out</button>
      </div>
      {children}
    </div>
  );
}

function AdminLogin() {
  const [email, setEmail] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await fetch("/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" },
                                                  body: JSON.stringify({ email }) });
    const out = await res.json().catch(() => ({}));
    setMsg(out.message ?? out.error ?? "Something went wrong.");
    setBusy(false);
  }
  return (
    <form onSubmit={send} className="mx-auto max-w-sm space-y-3">
      <h1 className="text-xl font-semibold">Admin sign-in</h1>
      <p className="text-sm text-slate-600">Enter your admin email and we&apos;ll send a one-time sign-in link.</p>
      <input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)}
             placeholder="you@example.com" autoComplete="email" />
      <button disabled={busy} className="w-full rounded-lg bg-slate-900 px-4 py-2 text-white disabled:bg-slate-400">
        {busy ? "Sending…" : "Email me a sign-in link"}
      </button>
      {msg && <p className="text-sm text-slate-700">{msg}</p>}
    </form>
  );
}

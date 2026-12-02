import { connection } from "next/server";
import { Suspense } from "react";
import { adminClient } from "@/lib/server";

export default function TermsPage() {
  return (
    <Suspense fallback={<p className="text-slate-500">Loading…</p>}>
      <Terms />
    </Suspense>
  );
}

async function Terms() {
  await connection(); // read the terms in effect at request time, not at build time
  const { data } = await adminClient().from("terms_versions").select("version, body_md, effective_at")
    .lte("effective_at", new Date().toISOString()).order("effective_at", { ascending: false }).limit(1).single();
  if (!data) return <p>No terms published yet.</p>;
  // Plain rendering of the stored markdown (headings, bold and bullet lists only).
  return (
    <article className="mx-auto max-w-2xl space-y-3 text-sm">
      <p className="text-xs text-slate-500">Version {data.version}, effective {new Date(data.effective_at).toLocaleDateString()}</p>
      {data.body_md.split(/\n{2,}/).map((block: string, i: number) => {
        if (block.startsWith("# ")) return <h1 key={i} className="text-2xl font-semibold">{block.slice(2)}</h1>;
        if (block.split("\n").every((l) => l.startsWith("- "))) {
          return <ul key={i} className="list-disc space-y-1 pl-5">{block.split("\n").map((l, j) => <li key={j}>{l.slice(2)}</li>)}</ul>;
        }
        return <p key={i}>{block.replace(/\*\*/g, "")}</p>;
      })}
    </article>
  );
}

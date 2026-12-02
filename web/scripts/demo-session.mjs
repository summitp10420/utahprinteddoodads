// Dev helper: a throwaway password user with an uploaded, sliced model, so the quote page can be
// viewed in a browser before anonymous sign-ins are enabled. Writes the browser session to a file.
//   node --env-file=.env.local scripts/demo-session.mjs create <model.stl> <out.json>
//   node --env-file=.env.local scripts/demo-session.mjs delete <out.json>
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const [mode, a1, a2] = process.argv.slice(2);
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
const admin = createClient(URL_, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const base = "http://localhost:3000";

if (mode === "create") {
  const email = `demo-${randomBytes(5).toString("hex")}@example.com`;
  const password = randomBytes(18).toString("base64url");
  const { data: u } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  const client = createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  const { data: s } = await client.auth.signInWithPassword({ email, password });
  const bytes = readFileSync(a1);
  const call = async (path, body) => (await fetch(base + path, { method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session.access_token}` },
    body: JSON.stringify(body) })).json();
  const start = await call("/api/uploads", { filename: basename(a1), size_bytes: bytes.length });
  await client.storage.from("uploads").uploadToSignedUrl(start.path, start.token, new Blob([bytes]));
  await call(`/api/uploads/${start.upload_id}/complete`, {});
  const ref = new URL(URL_).hostname.split(".")[0];
  writeFileSync(a2, JSON.stringify({ storageKey: `sb-${ref}-auth-token`, session: s.session, userId: u.user.id,
                                     uploadId: start.upload_id, path: start.path }));
  console.log(`upload ${start.upload_id} created for a throwaway user`);
} else if (mode === "delete") {
  const d = JSON.parse(readFileSync(a1, "utf8"));
  const { data: sl } = await admin.from("slice_results").select("sliced_3mf_path").eq("upload_id", d.uploadId);
  const p = (sl ?? []).map((x) => x.sliced_3mf_path).filter(Boolean);
  if (p.length) await admin.storage.from("sliced").remove(p);
  await admin.storage.from("uploads").remove([d.path]);
  await admin.from("quotes").delete().eq("upload_id", d.uploadId);
  await admin.from("uploads").delete().eq("id", d.uploadId);
  await admin.from("customers").delete().eq("auth_user_id", d.userId);
  await admin.auth.admin.deleteUser(d.userId);
  console.log("deleted demo user and data");
}

// End-to-end test of the website's API against the running dev server, the live Supabase
// project and the background worker. Uses throwaway password users (not anonymous sign-in) so it
// runs even before anonymous sign-ins are enabled; deletes everything it created.
//
//   cd web; node --env-file=.env.local scripts/e2e.mjs [--base http://localhost:3000]
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const base = process.argv.includes("--base") ? process.argv[process.argv.indexOf("--base") + 1] : "http://localhost:3000";
const CORPUS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "worker", "tests", "corpus");
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
const PUB = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const admin = createClient(URL_, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });

let failures = 0;
const check = (label, cond, detail = "") => {
  if (!cond) failures++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${label} ${detail}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const created = { users: [], uploads: [], paths: [] };

async function newUser() {
  const email = `e2e-web-${randomBytes(5).toString("hex")}@example.com`;
  const password = randomBytes(18).toString("base64url");
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  created.users.push(data.user.id);
  const client = createClient(URL_, PUB, { auth: { persistSession: false } });
  const { data: s, error: e2 } = await client.auth.signInWithPassword({ email, password });
  if (e2) throw e2;
  return { client, token: s.session.access_token, id: data.user.id };
}

async function call(user, path, body = {}) {
  const res = await fetch(base + path, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${user.token}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function uploadFile(user, name) {
  const bytes = readFileSync(join(CORPUS, name));
  const start = await call(user, "/api/uploads", { filename: name, size_bytes: bytes.length });
  if (start.status !== 200) throw new Error(`start upload: ${JSON.stringify(start.body)}`);
  created.uploads.push(start.body.upload_id);
  created.paths.push(start.body.path);
  const { error } = await user.client.storage.from("uploads").uploadToSignedUrl(start.body.path, start.body.token,
    new Blob([bytes]), { contentType: "application/octet-stream" });
  if (error) throw error;
  const done = await call(user, `/api/uploads/${start.body.upload_id}/complete`);
  if (done.status !== 200) throw new Error(`complete: ${JSON.stringify(done.body)}`);
  return start.body.upload_id;
}

async function waitFor(user, uploadId, statuses, timeoutS = 180) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutS * 1000) {
    const { data } = await user.client.from("uploads").select("status").eq("id", uploadId).single();
    if (statuses.includes(data.status)) return data.status;
    await sleep(1500);
  }
  throw new Error(`timed out waiting for ${statuses} on ${uploadId}`);
}

async function waitSlice(user, specId, timeoutS = 180) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutS * 1000) {
    const { data } = await user.client.from("slice_results").select("status, grams_total, grams_support, max_per_plate")
      .eq("spec_selection_id", specId).order("created_at", { ascending: false }).limit(1);
    if (data?.[0] && ["succeeded", "failed"].includes(data[0].status)) return data[0];
    await sleep(1500);
  }
  throw new Error(`timed out waiting for slice of spec ${specId}`);
}

async function main() {
  const a = await newUser();
  const b = await newUser();

  // 1. Cube: upload -> check -> Economy slice -> quote
  const cube = await uploadFile(a, "good_cube_20mm.stl");
  check("cube sliced by the background worker", (await waitFor(a, cube, ["sliced", "slice_failed", "rejected"])) === "sliced");
  const { data: specs } = await a.client.from("spec_selections").select("*").eq("upload_id", cube);
  const economy = specs.find((s) => s.is_economy_default);
  check("Economy spec created", !!economy, economy?.layer_preset);
  const q1 = await call(a, "/api/quotes", { spec_selection_id: economy.id });
  const { data: minRow } = await admin.from("config").select("value").eq("key", "order_minimum_cents").eq("is_current", true).single();
  check("Economy quote priced (at least the current minimum)", q1.status === 200 && q1.body.quote.total_cents >= Number(minRow.value),
    q1.body.quote && `$${(q1.body.quote.total_cents / 100).toFixed(2)} (${q1.body.quote.line_items.map((l) => l.kind).join(", ")})`);

  // 2. Change settings: Fine, 40% infill, 3 walls, quantity 5 -> re-slice -> quote x5
  const spec = { material_id: economy.material_id, layer_preset: "fine_012", infill_pct: 40, wall_count: 3,
                 supports: "auto", orientation: "as_uploaded", quantity: 5 };
  const s2 = await call(a, `/api/uploads/${cube}/specs`, spec);
  check("new spec accepted", s2.status === 200, s2.body.error ?? "");
  const sl2 = await waitSlice(a, s2.body.spec_selection_id);
  check("re-sliced with new settings", sl2.status === "succeeded", `${sl2.grams_total} g`);
  const q2 = await call(a, "/api/quotes", { spec_selection_id: s2.body.spec_selection_id });
  const mat = q2.body.quote?.line_items.find((l) => l.kind === "material");
  check("quantity 5 priced as 5 x part + handling once", mat?.qty === 5 && mat.total_cents === mat.unit_cents * 5,
    q2.body.quote && `$${(q2.body.quote.total_cents / 100).toFixed(2)}`);
  const { data: active } = await a.client.from("quotes").select("id, status").eq("upload_id", cube);
  check("older quote superseded", active.filter((x) => x.status === "active").length === 1);
  const same = await call(a, `/api/uploads/${cube}/specs`, spec);
  check("identical spec is reused, not duplicated", same.body.spec_selection_id === s2.body.spec_selection_id);
  const bad = await call(a, `/api/uploads/${cube}/specs`, { ...spec, infill_pct: 150 });
  check("invalid spec rejected", bad.status === 400, bad.body.error);
  const tooMany = await call(a, `/api/uploads/${cube}/specs`, { ...spec, quantity: 999 });
  check("quantity over the cap rejected", tooMany.status === 400, tooMany.body.error);

  // 3. Inch cube: units question -> accept rescale -> sliced at 25.4 mm
  const inch = await uploadFile(a, "inch_cube.stl");
  check("inch cube waits for the units answer", (await waitFor(a, inch, ["awaiting_acceptance", "sliced", "rejected"])) === "awaiting_acceptance");
  const u = await call(a, `/api/uploads/${inch}/units`, { answer: "rescale" });
  check("rescale accepted", u.status === 200, u.body.error ?? "");
  check("rescaled cube sliced", (await waitFor(a, inch, ["sliced", "slice_failed", "rejected"])) === "sliced");
  const { data: inchUp } = await a.client.from("uploads").select("bbox_mm, scale_applied").eq("id", inch).single();
  check("bbox is 25.4 mm after rescale", inchUp.bbox_mm.every((d) => Math.abs(d - 25.4) < 0.01), JSON.stringify(inchUp));

  // 4. Overhang T: warning must be accepted (recorded with time/IP/UA)
  const t = await uploadFile(a, "overhang_t.stl");
  await waitFor(a, t, ["sliced", "slice_failed", "rejected"]);
  const { data: fr } = await a.client.from("filter_results").select("filter_findings(id, code, requires_acceptance)")
    .eq("upload_id", t).order("ran_at", { ascending: false }).limit(1).single();
  const warn = fr.filter_findings.find((f) => f.requires_acceptance);
  check("overhang warning raised", warn?.code === "large_overhang_area");
  const acc = await call(a, `/api/uploads/${t}/accept`, { finding_ids: [warn.id] });
  const { data: rows } = await admin.from("finding_acceptances").select("ip, user_agent, accepted_at").eq("filter_finding_id", warn.id);
  check("acceptance recorded with time and browser", acc.status === 200 && rows.length === 1 && !!rows[0].user_agent);

  // 5. Rejected file never gets a quote
  const big = await uploadFile(a, "too_big_300mm.stl");
  check("oversize file rejected", (await waitFor(a, big, ["rejected", "sliced"])) === "rejected");
  const noSpec = await call(a, `/api/uploads/${big}/specs`, spec);
  check("rejected file can't be quoted", noSpec.status === 409);

  // 6. Isolation: customer B can't see or touch A's upload
  const { data: peek } = await b.client.from("uploads").select("id").eq("id", cube);
  check("B can't read A's upload", peek.length === 0);
  const steal = await call(b, `/api/uploads/${cube}/specs`, spec);
  check("B can't add specs to A's upload", steal.status === 404);
  const stealQ = await call(b, "/api/quotes", { spec_selection_id: s2.body.spec_selection_id });
  check("B can't quote A's spec", stealQ.status === 404);
  const { data: path } = await b.client.from("slice_results").select("sliced_3mf_path").limit(1);
  check("B can't read slice storage paths", path === null);

  // 7. Bad input
  const typ = await call(a, "/api/uploads", { filename: "model.step", size_bytes: 100 });
  check("unsupported file type refused", typ.status === 400, typ.body.error);
  const anon = await fetch(base + "/api/uploads", { method: "POST", body: "{}" });
  check("no session -> 401", anon.status === 401);
}

async function cleanup() {
  if (created.paths.length) await admin.storage.from("uploads").remove(created.paths);
  for (const id of created.uploads) {
    const { data: sl } = await admin.from("slice_results").select("sliced_3mf_path").eq("upload_id", id);
    const p = (sl ?? []).map((x) => x.sliced_3mf_path).filter(Boolean);
    if (p.length) await admin.storage.from("sliced").remove(p);
    await admin.from("quotes").delete().eq("upload_id", id);
    await admin.from("uploads").delete().eq("id", id);
  }
  for (const uid of created.users) {
    await admin.from("customers").delete().eq("auth_user_id", uid);
    await admin.auth.admin.deleteUser(uid);
  }
  console.log(`cleaned up ${created.uploads.length} uploads, ${created.users.length} users`);
}

try {
  await main();
} catch (e) {
  failures++;
  console.error("ERROR", e);
} finally {
  await cleanup();
  console.log(failures ? `E2E FAILED (${failures})` : "WEB E2E OK");
  process.exit(failures ? 1 : 0);
}

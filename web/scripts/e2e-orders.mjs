// End-to-end test of checkout, the Stripe webhook and the admin order flow (KNOWN_BUGS KB-23).
// Runs against a local dev server (`npm run dev`) with the live Supabase project, the desktop
// worker and Stripe TEST mode. Throwaway users on example.com (never emailed); cleans up.
//
//   cd web; node --env-file=.env.local scripts/e2e-orders.mjs [--base http://localhost:3000]
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Stripe from "stripe";

const base = process.argv.includes("--base") ? process.argv[process.argv.indexOf("--base") + 1] : "http://localhost:3000";
const CORPUS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "worker", "tests", "corpus");
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
const PUB = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const admin = createClient(URL_, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
if (!process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_")) throw new Error("needs a Stripe TEST key in .env.local");
if (!process.env.STRIPE_WEBHOOK_SECRET?.startsWith("whsec_")) throw new Error("needs STRIPE_WEBHOOK_SECRET in .env.local");
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

let failures = 0;
const check = (label, cond, detail = "") => {
  if (!cond) failures++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${label} ${detail}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const created = { users: [], uploads: [], paths: [], configRestore: [] };

async function newUser(role) {
  const email = `e2e-orders-${randomBytes(5).toString("hex")}@example.com`;
  const password = randomBytes(18).toString("base64url");
  const { data, error } = await admin.auth.admin.createUser({
    email, password, email_confirm: true, ...(role ? { app_metadata: { role } } : {}),
  });
  if (error) throw error;
  created.users.push(data.user.id);
  const client = createClient(URL_, PUB, { auth: { persistSession: false } });
  const { data: s, error: e2 } = await client.auth.signInWithPassword({ email, password });
  if (e2) throw e2;
  return { client, token: s.session.access_token, id: data.user.id, email };
}

async function call(user, path, body = {}) {
  const res = await fetch(base + path, {
    method: "POST", headers: { "Content-Type": "application/json", ...(user ? { Authorization: `Bearer ${user.token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function quoteFor(user, model) {
  const bytes = readFileSync(join(CORPUS, model));
  const start = await call(user, "/api/uploads", { filename: model, size_bytes: bytes.length });
  if (start.status !== 200) throw new Error(`upload: ${JSON.stringify(start.body)}`);
  created.uploads.push(start.body.upload_id);
  created.paths.push(start.body.path);
  await user.client.storage.from("uploads").uploadToSignedUrl(start.body.path, start.body.token, new Blob([bytes]));
  await call(user, `/api/uploads/${start.body.upload_id}/complete`);
  for (let i = 0; i < 120; i++) {
    const { data: u } = await user.client.from("uploads").select("status").eq("id", start.body.upload_id).single();
    if (u.status === "sliced") break;
    if (["rejected", "slice_failed"].includes(u.status)) throw new Error(`upload ${u.status}`);
    await sleep(1500);
  }
  const { data: spec } = await user.client.from("spec_selections").select("id").eq("upload_id", start.body.upload_id).single();
  const q = await call(user, "/api/quotes", { spec_selection_id: spec.id });
  if (q.status !== 200) throw new Error(`quote: ${JSON.stringify(q.body)}`);
  return { uploadId: start.body.upload_id, quote: q.body.quote };
}

/** Simulate Stripe's webhook for a paid session, backed by a REAL test-mode PaymentIntent. */
async function payViaWebhook(session, amount) {
  const pi = await stripe.paymentIntents.create({
    amount, currency: "usd", payment_method: "pm_card_visa", confirm: true,
    automatic_payment_methods: { enabled: true, allow_redirects: "never" },
    metadata: { purpose: "e2e-orders test", order_id: session.metadata.order_id },
  });
  const event = {
    id: `evt_e2e_${randomBytes(8).toString("hex")}`, object: "event", type: "checkout.session.completed",
    api_version: "2026-06-24.dahlia", created: Math.floor(Date.now() / 1000), livemode: false,
    data: { object: { ...session, status: "complete", payment_status: "paid", payment_intent: pi.id,
                      amount_total: amount, currency: "usd", total_details: { amount_tax: 0, amount_discount: 0, amount_shipping: 0 } } },
  };
  return { event, piId: pi.id };
}

async function sendWebhook(event, secret = process.env.STRIPE_WEBHOOK_SECRET) {
  const payload = JSON.stringify(event);
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
  const res = await fetch(`${base}/api/stripe/webhook`, { method: "POST", headers: { "stripe-signature": header }, body: payload });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function orderRow(id) {
  return (await admin.from("orders").select("*").eq("id", id).single()).data;
}

async function main() {
  const cust = await newUser(null);
  const boss = await newUser("admin");
  const { data: terms } = await admin.from("terms_versions").select("version").order("effective_at", { ascending: false }).limit(1).single();

  // ---------------------------------------------------------------- checkout
  const one = await quoteFor(cust, "good_cube_20mm.stl");
  const noTerms = await call(cust, "/api/checkout", { quote_id: one.quote.id, email: cust.email, terms_version: terms.version });
  check("checkout refuses without terms", noTerms.status === 400, noTerms.body.error);
  const badMail = await call(cust, "/api/checkout", { quote_id: one.quote.id, email: "nope", accept_terms: true, terms_version: terms.version });
  check("checkout refuses a bad email", badMail.status === 400);
  const co = await call(cust, "/api/checkout", { quote_id: one.quote.id, email: cust.email, accept_terms: true, terms_version: terms.version });
  check("checkout creates a Stripe session", co.status === 200 && co.body.url?.startsWith("https://checkout.stripe.com/"), co.body.error ?? "");
  const orderId = co.body.order_id;
  const otherCust = await newUser(null);
  const steal = await call(otherCust, "/api/checkout", { quote_id: one.quote.id, email: otherCust.email, accept_terms: true, terms_version: terms.version });
  check("another customer can't check out this quote", steal.status === 404);

  const { data: pay0 } = await admin.from("payments").select("stripe_checkout_session_id").eq("order_id", orderId).single();
  const session = await stripe.checkout.sessions.retrieve(pay0.stripe_checkout_session_id);
  check("session carries order id and automatic tax", session.metadata.order_id === orderId && session.automatic_tax.enabled === true);

  // ---------------------------------------------------------------- webhook
  const forged = await sendWebhook({ id: "evt_forged", type: "checkout.session.completed", data: { object: {} } }, "whsec_wrong");
  check("webhook rejects a bad signature", forged.status === 400);
  const { event, piId } = await payViaWebhook(session, one.quote.total_cents);
  const wh = await sendWebhook(event);
  check("signed webhook accepted", wh.status === 200, JSON.stringify(wh.body));
  let o = await orderRow(orderId);
  check("order paid -> in review", o.status === "in_review");
  const again = await sendWebhook(event);
  check("duplicate webhook ignored", again.status === 200 && again.body.duplicate === true);
  const { data: pays } = await admin.from("payments").select("status, amount_cents").eq("order_id", orderId);
  check("exactly one successful payment", pays.length === 1 && pays[0].status === "succeeded");

  // ---------------------------------------------------------------- access control
  const asCustomer = await call(cust, `/api/admin/orders/${orderId}/action`, { action: "approve" });
  check("customer can't use admin actions (403)", asCustomer.status === 403);
  const asNobody = await call(null, `/api/admin/orders/${orderId}/action`, { action: "approve" });
  check("anonymous can't use admin actions (401)", asNobody.status === 401);
  const { data: peek } = await cust.client.from("orders").select("id, status");
  check("customer sees only their own orders", peek.length === 1 && peek[0].id === orderId);

  // ---------------------------------------------------------------- admin flow with a failed print
  const act = (action, extra = {}) => call(boss, `/api/admin/orders/${orderId}/action`, { action, ...extra });
  const wrong = await act("complete");
  check("invalid step refused", wrong.status === 409, wrong.body.error);
  check("approve", (await act("approve")).status === 200);
  check("start print", (await act("start_print")).status === 200);
  const noCat = await act("failed", { note: "spaghetti" });
  check("failed print needs a cause", noCat.status === 400);
  check("print failed (printer)", (await act("failed", { note: "nozzle clog", category: "printer" })).status === 200);
  check("reprint", (await act("reprint")).status === 200);
  check("start print again", (await act("start_print")).status === 200);
  check("printed", (await act("printed", { actual_grams: 3.9 })).status === 200);
  const ready = await act("ready", { note: "Ring the side door." });
  check("ready for pickup (test address: no real email)", ready.status === 200 && ready.body.emailed === false);
  check("completed", (await act("complete")).status === 200);
  o = await orderRow(orderId);
  check("order completed", o.status === "completed");
  const { data: jobs } = await admin.from("print_jobs").select("attempt, status, failure_category, actual_grams").eq("order_id", orderId).order("attempt");
  check("two print attempts recorded", jobs.length === 2 && jobs[0].status === "failed" && jobs[0].failure_category === "printer"
        && jobs[1].status === "succeeded" && Number(jobs[1].actual_grams) === 3.9, JSON.stringify(jobs));
  const { data: hist } = await admin.from("order_status_history").select("to_status, actor_kind, actor_id").eq("order_id", orderId).order("created_at");
  const adminSteps = hist.filter((h) => h.actor_kind === "admin");
  check("admin steps recorded with the admin's id", adminSteps.length === 8 && adminSteps.every((h) => h.actor_id === boss.id),
        hist.map((h) => `${h.to_status}:${h.actor_kind}`).join(" "));
  const { data: notes } = await admin.from("admin_notes").select("body").eq("entity_id", orderId);
  check("notes kept for reasons", notes.some((n) => n.body.includes("nozzle clog")));
  const dl = await call(boss, `/api/admin/orders/${orderId}/file`, { kind: "sliced" });
  check("admin can download the sliced 3MF", dl.status === 200 && (await fetch(dl.body.url)).ok);

  // ---------------------------------------------------------------- refuse + real refund
  const two = await quoteFor(cust, "good_cube_20mm.stl");
  // A second quote on the same file would supersede; use a fresh upload's quote as order 2.
  const co2 = await call(cust, "/api/checkout", { quote_id: two.quote.id, email: cust.email, accept_terms: true, terms_version: terms.version });
  const order2 = co2.body.order_id;
  const { data: p2 } = await admin.from("payments").select("stripe_checkout_session_id").eq("order_id", order2).single();
  const s2 = await stripe.checkout.sessions.retrieve(p2.stripe_checkout_session_id);
  const paid2 = await payViaWebhook(s2, two.quote.total_cents);
  await sendWebhook(paid2.event);
  const noReason = await call(boss, `/api/admin/orders/${order2}/action`, { action: "refuse" });
  check("refuse needs a reason", noReason.status === 400);
  const refused = await call(boss, `/api/admin/orders/${order2}/action`, { action: "refuse", note: "Test: file not printable" });
  check("refuse + refund", refused.status === 200 && refused.body.refund?.ok === true, JSON.stringify(refused.body.refund ?? refused.body));
  const o2 = await orderRow(order2);
  const { data: pay2 } = await admin.from("payments").select("status, refunded_cents, amount_cents").eq("order_id", order2).single();
  check("order refunded, payment refunded in full", o2.status === "refunded" && pay2.status === "refunded" && pay2.refunded_cents === pay2.amount_cents);
  const stripeRefunds = await stripe.refunds.list({ payment_intent: paid2.piId });
  check("refund exists in Stripe", stripeRefunds.data.length === 1 && stripeRefunds.data[0].status === "succeeded");

  // ---------------------------------------------------------------- settings
  const { data: m } = await admin.from("config").select("value").eq("key", "markup").eq("is_current", true).single();
  const out = await call(boss, "/api/admin/config", { key: "markup", value: 120 });
  check("typo guard: markup 120 rejected", out.status === 400, out.body.error);
  const set = await call(boss, "/api/admin/config", { key: "markup", value: Number(m.value) + 0.01 });
  check("markup saved as a new version", set.status === 200 && set.body.version > 1);
  const back = await call(boss, "/api/admin/config", { key: "markup", value: Number(m.value) });
  check("markup restored", back.status === 200);
  const notAllowed = await call(boss, "/api/admin/config", { key: "filter.allowed_types", value: 1 });
  check("non-editable key refused", notAllowed.status === 400);
  const custCfg = await call(cust, "/api/admin/config", { key: "markup", value: 2 });
  check("customer can't change prices", custCfg.status === 403);

  // ---------------------------------------------------------------- materials catalog
  const anonMaterials = async () => (await createClient(URL_, PUB, { auth: { persistSession: false } })
    .from("materials").select("id, color_name")).data ?? [];
  const before = await anonMaterials();
  const badProfile = await call(boss, "/api/admin/materials", { profile_name: "No Such Profile", color_name: "X", color_hex: "#112233", cost_per_g_cents: 2 });
  check("unknown filament profile refused", badProfile.status === 400, badProfile.body.error);
  const custAdd = await call(cust, "/api/admin/materials", { profile_name: "Bambu PETG HF @BBL X2D 0.4 nozzle", color_name: "X", color_hex: "#112233", cost_per_g_cents: 2 });
  check("customer can't add materials", custAdd.status === 403);
  const { data: hadProfile } = await admin.from("slicer_profiles").select("id").eq("kind", "filament").eq("name", "Bambu PETG HF @BBL X2D 0.4 nozzle");
  created.slicerProfileExisted = (hadProfile ?? []).length > 0;
  const addM = await call(boss, "/api/admin/materials", { profile_name: "Bambu PETG HF @BBL X2D 0.4 nozzle", color_name: "E2E Teal",
                                                          color_hex: "#14b8a6", cost_per_g_cents: 3.2, needs_drying: false });
  check("admin adds a PETG color", addM.status === 200, addM.body.error ?? "");
  created.materialId = addM.body.id;
  check("new material hidden until verified", !(await anonMaterials()).some((m) => m.id === addM.body.id));
  const dup = await call(boss, "/api/admin/materials", { profile_name: "Bambu PETG HF @BBL X2D 0.4 nozzle", color_name: "E2E Teal",
                                                         color_hex: "#14b8a6", cost_per_g_cents: 3.2 });
  check("duplicate material refused", dup.status === 409);
  let mat;
  for (let i = 0; i < 90; i++) {
    mat = (await admin.from("materials").select("verified_at, verify_error").eq("id", addM.body.id).single()).data;
    if (mat.verified_at || mat.verify_error) break;
    await sleep(2000);
  }
  check("worker test-sliced it on the build plate (PETG OK on Textured PEI)", !!mat.verified_at && !mat.verify_error, mat.verify_error ?? "");
  check("verified material visible to customers", (await anonMaterials()).some((m) => m.id === addM.body.id));
  await call(boss, `/api/admin/materials/${addM.body.id}`, { in_stock: false });
  check("out of stock hides it", !(await anonMaterials()).some((m) => m.id === addM.body.id));
  await call(boss, `/api/admin/materials/${addM.body.id}`, { in_stock: true, retired: true });
  check("retired hides it", !(await anonMaterials()).some((m) => m.id === addM.body.id));
  check("original materials untouched", JSON.stringify((await anonMaterials()).map((m) => m.id).sort()) === JSON.stringify(before.map((m) => m.id).sort()));
  const { data: cheapest } = await admin.from("materials").select("id, cost_per_g_cents").eq("in_stock", true).eq("retired", false)
    .not("verified_at", "is", null).order("cost_per_g_cents").limit(1).single();
  check("Economy material is the cheapest offered (not the 3.2¢ PETG)", cheapest.id !== addM.body.id && Number(cheapest.cost_per_g_cents) <= 3.2);
  const bedBad = await call(boss, "/api/admin/config", { key: "printer.bed_type", value: "Smooth PEI Plate" });
  check("untested plate name refused", bedBad.status === 400);

  return { piIds: [piId, paid2.piId] };
}

async function cleanup() {
  for (const id of created.uploads) {
    const { data: q } = await admin.from("quotes").select("id").eq("upload_id", id);
    for (const { id: qid } of q ?? []) {
      const { data: ords } = await admin.from("orders").select("id").eq("quote_id", qid);
      for (const { id: oid } of ords ?? []) {
        await admin.from("print_jobs").delete().eq("order_id", oid);
        await admin.from("payments").delete().eq("order_id", oid);
        await admin.from("admin_notes").delete().eq("entity_id", oid);
        await admin.from("orders").delete().eq("id", oid);
      }
    }
    const { data: sl } = await admin.from("slice_results").select("sliced_3mf_path").eq("upload_id", id);
    const p = (sl ?? []).map((x) => x.sliced_3mf_path).filter(Boolean);
    if (p.length) await admin.storage.from("sliced").remove(p);
    await admin.from("quotes").delete().eq("upload_id", id);
    await admin.from("uploads").delete().eq("id", id);
  }
  if (created.paths.length) await admin.storage.from("uploads").remove(created.paths);
  await admin.from("stripe_events").delete().like("event_id", "evt_e2e_%");
  if (created.materialId) {
    const { data: m } = await admin.from("materials").select("filament_profile_id").eq("id", created.materialId).maybeSingle();
    await admin.from("worker_tasks").delete().eq("material_id", created.materialId);
    await admin.from("materials").delete().eq("id", created.materialId);
    if (m && created.slicerProfileExisted === false) await admin.from("slicer_profiles").delete().eq("id", m.filament_profile_id);
  }
  for (const uid of created.users) {
    await admin.from("customers").delete().eq("auth_user_id", uid);
    await admin.auth.admin.deleteUser(uid);
  }
  console.log(`cleaned up ${created.uploads.length} uploads, ${created.users.length} users (Stripe test objects stay in the sandbox)`);
}

try {
  await main();
} catch (e) {
  failures++;
  console.error("ERROR", e);
} finally {
  await cleanup();
  console.log(failures ? `ORDERS E2E FAILED (${failures})` : "ORDERS E2E OK");
  process.exit(failures ? 1 : 0);
}

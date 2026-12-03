// POST /api/admin/login {email} -> emails a one-time sign-in link, but only to admin accounts.
// Sent through our Gmail (Supabase's built-in email is rate-limited). The reply is identical for
// every address so this can't be used to find out who is an admin.
import { sendEmail, siteUrl } from "@/lib/orders";
import { adminClient, jsonError, readJson } from "@/lib/server";

const GENERIC = { ok: true, message: "If that address belongs to an admin, a sign-in link is on its way. It works once, for 1 hour." };

export async function POST(req: Request) {
  try {
    const email = String((await readJson(req)).email ?? "").trim().toLowerCase();
    if (!email.includes("@") || email.length > 254) return Response.json(GENERIC);
    const db = adminClient();
    const { data: customers } = await db.from("customers").select("auth_user_id").eq("email", email).limit(5);
    for (const c of customers ?? []) {
      if (!c.auth_user_id) continue;
      const { data } = await db.auth.admin.getUserById(c.auth_user_id);
      if (data.user?.app_metadata?.role !== "admin") continue;
      const { data: link, error } = await db.auth.admin.generateLink({ type: "magiclink", email });
      if (error || !link.properties?.hashed_token) {
        console.error("admin login: generateLink failed", error?.message);
        break;
      }
      const url = `${siteUrl()}/admin/auth?th=${encodeURIComponent(link.properties.hashed_token)}`;
      await sendEmail(email, "Utah Printed Doodads admin sign-in", [
        "Click to sign in to the admin pages (works once, for 1 hour):", "", url, "",
        "If you didn't ask for this, ignore this email. Nobody can sign in without the link.",
      ].join("\n"));
      break;
    }
    return Response.json(GENERIC);
  } catch (e) {
    return jsonError(e);
  }
}

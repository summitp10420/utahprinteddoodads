// POST /api/admin/config {key, value} -> new version of a numeric setting (old versions are kept;
// existing quotes keep the rates they were made with).
import { requireAdmin } from "@/lib/admin";
import { HttpError, jsonError, readJson } from "@/lib/server";
import { CHOICES, EDITABLE } from "@/lib/settings";


export async function POST(req: Request) {
  try {
    const a = await requireAdmin(req);
    const body = await readJson(req);
    const key = String(body.key ?? "");
    const choice = CHOICES[key];
    if (choice) {
      const v = String(body.value ?? "");
      if (!choice.options.includes(v)) throw new HttpError(400, `${choice.label}: pick one of the listed options.`);
      const { data: cur } = await a.db.from("config").select("value, is_public").eq("key", key).eq("is_current", true).maybeSingle();
      if (cur?.value === v) return Response.json({ ok: true, unchanged: true });
      const { data, error } = await a.db.from("config").insert({ key, value: v, is_public: cur?.is_public ?? false })
        .select("key, value, version").single();
      if (error) throw error;
      return Response.json({ ok: true, ...data });
    }
    const rule = EDITABLE[key];
    if (!rule) throw new HttpError(400, "That setting can't be edited here.");
    const value = Number(body.value);
    if (!Number.isFinite(value)) throw new HttpError(400, "Enter a number.");
    if (rule.int && !Number.isInteger(value)) throw new HttpError(400, "Enter a whole number.");
    if (value < rule.min || value > rule.max) throw new HttpError(400, `${rule.label}: must be between ${rule.min} and ${rule.max}.`);

    const { data: cur } = await a.db.from("config").select("value, is_public").eq("key", key).eq("is_current", true).maybeSingle();
    if (cur && Number(cur.value) === value) return Response.json({ ok: true, unchanged: true });
    const { data, error } = await a.db.from("config").insert({ key, value, is_public: cur?.is_public ?? false })
      .select("key, value, version").single();
    if (error) throw error;
    return Response.json({ ok: true, ...data });
  } catch (e) {
    return jsonError(e);
  }
}

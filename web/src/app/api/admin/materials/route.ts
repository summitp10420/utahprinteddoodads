// POST /api/admin/materials {profile_name, color_name, color_hex, cost_per_g_cents, display_order?,
// abrasive?, needs_drying?, ams_compatible?} -> new material (hidden from customers until the
// worker's test slice with its Bambu profile succeeds).
import { requireAdmin } from "@/lib/admin";
import { adminClient, HttpError, jsonError, readJson } from "@/lib/server";

const HEX = /^#[0-9A-Fa-f]{6}$/;

export async function POST(req: Request) {
  try {
    const a = await requireAdmin(req);
    const b = await readJson(req);
    const profileName = String(b.profile_name ?? "");
    const color = String(b.color_name ?? "").trim().slice(0, 40);
    const hex = String(b.color_hex ?? "");
    const cost = Number(b.cost_per_g_cents);
    if (!color) throw new HttpError(400, "Give the color a name (e.g. Galaxy Black).");
    if (!HEX.test(hex)) throw new HttpError(400, "Pick a swatch color.");
    if (!(cost > 0 && cost <= 100)) throw new HttpError(400, "Cost per gram must be between 0 and 100 cents.");

    // Only profiles the worker reported it can use on this printer.
    const { data: prof } = await a.db.from("filament_profiles_available").select("*").eq("name", profileName).maybeSingle();
    if (!prof) throw new HttpError(400, "Pick a filament profile from the list.");
    if (prof.is_support) throw new HttpError(400, "Support-only filaments can't be offered as a print material.");

    // The worker slices with slicer_profiles rows; add one for this profile if needed.
    let { data: sp } = await a.db.from("slicer_profiles").select("id").eq("printer_model", prof.printer_model)
      .eq("kind", "filament").eq("name", profileName).limit(1).maybeSingle();
    if (!sp) {
      const ins = await a.db.from("slicer_profiles").insert({
        printer_model: prof.printer_model, kind: "filament", name: profileName,
        slicer_version: prof.slicer_version ?? "unknown", active: true,
      }).select("id").single();
      if (ins.error) throw ins.error;
      sp = ins.data;
    }

    const brandLine = profileName.split(" @")[0];
    const ins = await a.db.from("materials").insert({
      type: prof.filament_type ?? "PLA", brand_line: brandLine, color_name: color, color_hex: hex.toUpperCase(),
      density_g_cm3: prof.density_g_cm3 ?? 1.24, cost_per_g_cents: cost, in_stock: true, retired: false,
      verified_at: null, filament_profile_id: sp!.id,
      display_order: Number.isInteger(Number(b.display_order)) ? Number(b.display_order) : 100,
      abrasive: !!b.abrasive, needs_drying: !!b.needs_drying, ams_compatible: b.ams_compatible !== false,
    }).select("id").single();
    if (ins.error) {
      if (ins.error.code === "23505") throw new HttpError(409, `${brandLine} · ${color} already exists (restore it from Retired if needed).`);
      throw ins.error;
    }
    const task = await adminClient().from("worker_tasks").insert({ kind: "verify_material", material_id: ins.data.id, priority: 5 });
    if (task.error) throw task.error;
    return Response.json({ ok: true, id: ins.data.id });
  } catch (e) {
    return jsonError(e);
  }
}

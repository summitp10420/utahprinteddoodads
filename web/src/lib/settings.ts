// Settings the admin can edit, with sane ranges (shared by the settings page and the API).
export const EDITABLE: Record<string, { min: number; max: number; int?: boolean; label: string }> = {
  markup: { min: 1, max: 5, label: "Markup (1.20 = +20%)" },
  waste_factor: { min: 0, max: 1, label: "Material waste (0.10 = 10%)" },
  printer_purchase_price_cents: { min: 0, max: 10_000_000, int: true, label: "Printer price (cents)" },
  printer_lifetime_hours: { min: 100, max: 100_000, label: "Printer lifetime (hours)" },
  power_kw: { min: 0, max: 5, label: "Average power draw (kW)" },
  electricity_per_kwh_cents: { min: 0, max: 200, label: "Electricity (cents per kWh)" },
  maintenance_per_hour_cents: { min: 0, max: 1000, label: "Maintenance (cents per hour)" },
  failure_rate: { min: 0, max: 0.9, label: "Failure rate (0.10 = 10%)" },
  handling_fee_cents: { min: 0, max: 100_000, int: true, label: "Handling fee per order (cents)" },
  order_minimum_cents: { min: 0, max: 100_000, int: true, label: "Order minimum (cents)" },
  quote_ttl_days: { min: 1, max: 60, int: true, label: "Quote valid for (days)" },
  "worker.offline_after_s": { min: 20, max: 3600, int: true, label: "Worker offline after (seconds)" },
  "filter.max_file_mb": { min: 1, max: 500, label: "Max upload size (MB)" },
  "filter.min_wall_mm": { min: 0.1, max: 5, label: "Thin wall warning below (mm)" },
  "filter.overhang_area_mm2": { min: 0, max: 100_000, label: "Overhang warning above (mm²)" },
  "filter.min_base_contact_mm2": { min: 0, max: 10_000, label: "Small base warning below (mm²)" },
};


// Settings chosen from a fixed list. Plate names were tested against the Bambu Studio 2.9.2.62 CLI
// (--curr-bed-type); any other name crashes the slicer. Filaments must allow the plate (Bambu
// refuses e.g. PETG/ABS on the Cool Plate).
export const CHOICES: Record<string, { label: string; options: string[] }> = {
  "printer.bed_type": {
    label: "Build plate the X2D prints on",
    options: ["Textured PEI Plate", "High Temp Plate", "Engineering Plate", "Cool Plate", "Supertack Plate"],
  },
};

// The material Economy quotes use (DECISIONS #35). Stored as a material id in config; "" = automatic.
// Same key and rule as the worker's updworker/specs.py economy_material().
export const ECONOMY_MATERIAL_KEY = "economy_material_id";

type EconomyCandidate = { id: string; cost_per_g_cents: number | string; display_order?: number | null };

/** The owner's chosen material while it's offered (in stock, verified, not retired); otherwise the
 *  cheapest offered one. `offered` must contain only offered materials. */
export function economyMaterial<T extends EconomyCandidate>(offered: T[], chosenId: unknown): T | undefined {
  const chosen = typeof chosenId === "string" && chosenId ? offered.find((m) => m.id === chosenId) : undefined;
  if (chosen) return chosen;
  return [...offered].sort((a, b) => Number(a.cost_per_g_cents) - Number(b.cost_per_g_cents)
    || (a.display_order ?? 0) - (b.display_order ?? 0))[0];
}

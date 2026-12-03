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


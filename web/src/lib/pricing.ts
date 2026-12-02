// Quote pricing (PLAN.md §4). Money is integer cents; every rate comes from the config/materials
// tables. Pure function: the server route loads the rows and stores the result with a frozen
// snapshot of the rates used.

// Bump when the formula changes; stored in each quote rates_snapshot.
export const PRICING_VERSION = "plan-4-v1";

export type PricingConfig = {
  markup: number;
  waste_factor: number;
  printer_purchase_price_cents: number;
  printer_lifetime_hours: number;
  power_kw: number;
  electricity_per_kwh_cents: number;
  maintenance_per_hour_cents: number;
  failure_rate: number;
  handling_fee_cents: number;
  order_minimum_cents: number;
};

export const PRICING_KEYS: (keyof PricingConfig)[] = [
  "markup", "waste_factor", "printer_purchase_price_cents", "printer_lifetime_hours", "power_kw",
  "electricity_per_kwh_cents", "maintenance_per_hour_cents", "failure_rate", "handling_fee_cents",
  "order_minimum_cents",
];

export type LineItem = {
  kind: "material" | "machine" | "handling" | "minimum_adjustment";
  label: string;
  qty: number;
  unit_cents: number;
  total_cents: number;
};

export type PriceInput = {
  gramsTotal: number; // per part, from the slice
  printTimeS: number; // per part, from the slice
  quantity: number;
  materialCostPerGCents: number; // materials.cost_per_g_cents
  materialLabel: string;
};

export type Price = {
  lineItems: LineItem[];
  unitPriceCents: number; // one part, material + machine
  subtotalCents: number;
  minimumAdjustmentCents: number;
  totalCents: number; // before tax
  machineRateCentsPerHour: number;
};

const roundCents = (x: number) => Math.round(x + Number.EPSILON);

export function machineRateCentsPerHour(c: PricingConfig): number {
  const hourly =
    c.printer_purchase_price_cents / c.printer_lifetime_hours +
    c.power_kw * c.electricity_per_kwh_cents +
    c.maintenance_per_hour_cents;
  return (hourly / (1 - c.failure_rate)) * c.markup;
}

export function priceQuote(input: PriceInput, c: PricingConfig): Price {
  if (!(input.gramsTotal > 0) || !(input.printTimeS > 0)) {
    throw new Error("slice has no grams or time (KNOWN_BUGS KB-4)");
  }
  if (!Number.isInteger(input.quantity) || input.quantity < 1) throw new Error("quantity must be >= 1");
  if (!(c.failure_rate >= 0 && c.failure_rate < 1)) throw new Error("failure_rate must be in [0, 1)");

  const materialUnit = roundCents(
    input.gramsTotal * input.materialCostPerGCents * (1 + c.waste_factor) * c.markup,
  );
  const rate = machineRateCentsPerHour(c);
  const machineUnit = roundCents((input.printTimeS / 3600) * rate);
  const q = input.quantity;
  const handling = roundCents(c.handling_fee_cents);
  const items: LineItem[] = [
    { kind: "material", label: `${input.materialLabel}, ${input.gramsTotal.toFixed(1)} g per part`, qty: q,
      unit_cents: materialUnit, total_cents: materialUnit * q },
    { kind: "machine", label: `Printer time, ${formatDuration(input.printTimeS)} per part`, qty: q,
      unit_cents: machineUnit, total_cents: machineUnit * q },
    { kind: "handling", label: "Handling (review, plate removal, bagging)", qty: 1,
      unit_cents: handling, total_cents: handling },
  ];
  const subtotal = items.reduce((s, i) => s + i.total_cents, 0);
  const minimum = roundCents(c.order_minimum_cents);
  const adjustment = Math.max(0, minimum - subtotal);
  if (adjustment > 0) {
    items.push({ kind: "minimum_adjustment", label: "Order minimum adjustment", qty: 1,
                 unit_cents: adjustment, total_cents: adjustment });
  }
  return {
    lineItems: items,
    unitPriceCents: materialUnit + machineUnit,
    subtotalCents: subtotal,
    minimumAdjustmentCents: adjustment,
    totalCents: subtotal + adjustment,
    machineRateCentsPerHour: Math.round(rate * 100) / 100,
  };
}

export function formatDuration(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

export function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function pricingConfigFrom(rows: Record<string, unknown>): PricingConfig {
  const out = {} as PricingConfig;
  for (const k of PRICING_KEYS) {
    const v = Number(rows[k]);
    if (!Number.isFinite(v)) throw new Error(`config ${k} is missing or not a number`);
    out[k] = v;
  }
  return out;
}

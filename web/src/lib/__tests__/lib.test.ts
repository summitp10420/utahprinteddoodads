import { describe, expect, test } from "vitest";
import { formatDuration, machineRateCentsPerHour, priceQuote, pricingConfigFrom, type PricingConfig } from "../pricing";
import { canonicalJson, parseSpec, specHash, type Spec } from "../specs";
import { economyMaterial } from "../settings";

// PLAN.md §4 starting values (as seeded in supabase/seed.sql).
const CFG: PricingConfig = {
  markup: 1.2, waste_factor: 0.1, printer_purchase_price_cents: 180000, printer_lifetime_hours: 5000,
  power_kw: 0.35, electricity_per_kwh_cents: 11, maintenance_per_hour_cents: 15, failure_rate: 0.1,
  handling_fee_cents: 500, order_minimum_cents: 1000,
};
const PLA = { materialCostPerGCents: 2.0, materialLabel: "Bambu PLA Basic Black" };

describe("pricing", () => {
  test("machine rate matches PLAN.md (~$0.73/hr)", () => {
    expect(machineRateCentsPerHour(CFG)).toBeCloseTo(73.13, 2);
  });

  test("PLAN.md worked example: 50 g, 3 h -> $8.51, bumped to the $10 minimum", () => {
    const p = priceQuote({ gramsTotal: 50, printTimeS: 3 * 3600, quantity: 1, ...PLA }, CFG);
    const by = Object.fromEntries(p.lineItems.map((i) => [i.kind, i.total_cents]));
    expect(by.material).toBe(132);
    expect(by.machine).toBe(219);
    expect(by.handling).toBe(500);
    expect(p.subtotalCents).toBe(851);
    expect(p.minimumAdjustmentCents).toBe(149);
    expect(p.totalCents).toBe(1000);
  });

  test("quantity multiplies the part price; handling once", () => {
    const one = priceQuote({ gramsTotal: 120, printTimeS: 5 * 3600, quantity: 1, ...PLA }, CFG);
    const ten = priceQuote({ gramsTotal: 120, printTimeS: 5 * 3600, quantity: 10, ...PLA }, CFG);
    expect(ten.unitPriceCents).toBe(one.unitPriceCents);
    expect(ten.subtotalCents).toBe(one.unitPriceCents * 10 + 500);
    expect(ten.minimumAdjustmentCents).toBe(0);
    expect(ten.lineItems.every((i) => Number.isInteger(i.total_cents))).toBe(true);
  });

  test("refuses zero-gram slices and bad quantities", () => {
    expect(() => priceQuote({ gramsTotal: 0, printTimeS: 600, quantity: 1, ...PLA }, CFG)).toThrow(/KB-4/);
    expect(() => priceQuote({ gramsTotal: 3, printTimeS: 600, quantity: 0, ...PLA }, CFG)).toThrow();
    expect(() => priceQuote({ gramsTotal: 3, printTimeS: 600, quantity: 1.5, ...PLA }, CFG)).toThrow();
  });

  test("config rows are parsed and validated", () => {
    const rows = Object.fromEntries(Object.entries(CFG).map(([k, v]) => [k, v]));
    expect(pricingConfigFrom({ ...rows, extra: 1 })).toEqual(CFG);
    expect(() => pricingConfigFrom({ ...rows, markup: undefined })).toThrow(/markup/);
  });

  test("durations", () => {
    expect(formatDuration(760)).toBe("13 min");
    expect(formatDuration(3 * 3600)).toBe("3 h");
    expect(formatDuration(4967)).toBe("1 h 23 min");
  });
});

describe("spec hash parity with the worker", () => {
  const spec: Spec = {
    material_id: "00000000-0000-0000-0000-000000000001", layer_preset: "standard_020", infill_pct: 15,
    wall_count: 2, supports: "auto", orientation: "as_uploaded", quantity: 1, clean_supports: false,
    multi_color: false, use_embedded_3mf_settings: false,
  };

  test("canonical JSON and hash equal worker/tests/test_worker.py golden values", () => {
    expect(canonicalJson(spec)).toBe(
      '{"clean_supports":false,"infill_pct":15,"layer_preset":"standard_020",' +
        '"material_id":"00000000-0000-0000-0000-000000000001","multi_color":false,"orientation":"as_uploaded",' +
        '"quantity":1,"supports":"auto","use_embedded_3mf_settings":false,"wall_count":2}',
    );
    expect(specHash(spec)).toBe("8dba948da63da9cf9c7212cf2822ba51");
  });

  test("parseSpec validates and forces unsupported options off", () => {
    const [ok, err] = parseSpec({ ...spec, clean_supports: true, multi_color: true });
    expect(err).toBeNull();
    expect(ok!.clean_supports).toBe(false);
    expect(ok!.multi_color).toBe(false);
    expect(parseSpec({ ...spec, infill_pct: 101 })[1]).toMatch(/infill/);
    expect(parseSpec({ ...spec, quantity: 50 }, 20)[1]).toMatch(/1–20/);
    expect(parseSpec({ ...spec, layer_preset: "0.28" })[1]).toMatch(/preset/);
    expect(parseSpec({ ...spec, material_id: "x" })[1]).toMatch(/material/);
    expect(parseSpec({ ...spec, infill_pct: "15" })[1]).toMatch(/infill/);
  });
});

describe("economy material", () => {
  const offered = [
    { id: "black", cost_per_g_cents: "1.799", display_order: 1 },
    { id: "yellow", cost_per_g_cents: "1.499", display_order: 3 },
    { id: "petg", cost_per_g_cents: "1.699", display_order: 13 },
  ];
  test("automatic (unset or empty) picks the cheapest offered material", () => {
    expect(economyMaterial(offered, undefined)?.id).toBe("yellow");
    expect(economyMaterial(offered, "")?.id).toBe("yellow");
  });
  test("the owner's choice wins while it is offered", () => {
    expect(economyMaterial(offered, "black")?.id).toBe("black");
  });
  test("falls back to the cheapest when the chosen material is no longer offered", () => {
    expect(economyMaterial(offered, "retired-id")?.id).toBe("yellow");
    expect(economyMaterial([], "black")).toBeUndefined();
  });
  test("ties on cost go to the lower display order (same as the worker)", () => {
    expect(economyMaterial([{ id: "b", cost_per_g_cents: 2, display_order: 5 }, { id: "a", cost_per_g_cents: 2, display_order: 2 }], null)?.id).toBe("a");
  });
});

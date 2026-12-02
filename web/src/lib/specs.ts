// Spec selections shared with the worker (worker/updworker/specs.py). spec_hash must match the
// worker byte for byte: sha256 over the canonical JSON (sorted keys, no spaces) of SPEC_FIELDS,
// first 32 hex chars. Golden value tested in both test suites.
import { createHash } from "node:crypto";

export const LAYER_PRESETS = ["economy", "draft_024", "standard_020", "fine_012"] as const;
export const SUPPORTS = ["auto", "tree", "none"] as const;
export const ORIENTATIONS = ["as_uploaded", "auto"] as const;

export type Spec = {
  material_id: string;
  layer_preset: (typeof LAYER_PRESETS)[number];
  infill_pct: number;
  wall_count: number;
  supports: (typeof SUPPORTS)[number];
  orientation: (typeof ORIENTATIONS)[number];
  quantity: number;
  clean_supports: boolean;
  multi_color: boolean;
  use_embedded_3mf_settings: boolean;
};

export const SPEC_FIELDS: (keyof Spec)[] = [
  "material_id", "layer_preset", "infill_pct", "wall_count", "supports", "orientation", "quantity",
  "clean_supports", "multi_color", "use_embedded_3mf_settings",
];

export function canonicalJson(spec: Spec): string {
  const keys = [...SPEC_FIELDS].sort();
  return "{" + keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(spec[k] ?? null)}`).join(",") + "}";
}

export function specHash(spec: Spec): string {
  return createHash("sha256").update(canonicalJson(spec)).digest("hex").slice(0, 32);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validate untrusted input into a Spec. Returns [spec, null] or [null, error message]. */
export function parseSpec(body: unknown, maxQuantity = 400): [Spec, null] | [null, string] {
  const b = (body ?? {}) as Record<string, unknown>;
  const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) ? v : NaN);
  const spec: Spec = {
    material_id: String(b.material_id ?? ""),
    layer_preset: b.layer_preset as Spec["layer_preset"],
    infill_pct: int(b.infill_pct),
    wall_count: int(b.wall_count),
    supports: b.supports as Spec["supports"],
    orientation: b.orientation as Spec["orientation"],
    quantity: int(b.quantity),
    // Not offered until KNOWN_BUGS KB-1 is fixed; 3MF settings not honored yet (KB-13).
    clean_supports: false,
    multi_color: false,
    use_embedded_3mf_settings: false,
  };
  if (!UUID.test(spec.material_id)) return [null, "choose a material"];
  if (!LAYER_PRESETS.includes(spec.layer_preset)) return [null, "invalid layer preset"];
  if (!(spec.infill_pct >= 0 && spec.infill_pct <= 100)) return [null, "infill must be 0–100%"];
  if (!(spec.wall_count >= 1 && spec.wall_count <= 10)) return [null, "walls must be 1–10"];
  if (!SUPPORTS.includes(spec.supports)) return [null, "invalid supports option"];
  if (!ORIENTATIONS.includes(spec.orientation)) return [null, "invalid orientation"];
  if (!(spec.quantity >= 1 && spec.quantity <= maxQuantity)) return [null, `quantity must be 1–${maxQuantity}`];
  return [spec, null];
}

"""Spec selections: hashing, Economy defaults, and mapping a spec to Bambu process overrides.

spec_hash is shared with the web app (Phase 4), which must produce the same value:
    sha256 of the canonical JSON (sorted keys, no spaces) of SPEC_FIELDS, first 32 hex chars.
"""
from __future__ import annotations

import hashlib
import json

SPEC_FIELDS = ("material_id", "layer_preset", "infill_pct", "wall_count", "supports", "orientation",
               "quantity", "clean_supports", "multi_color", "use_embedded_3mf_settings")

# Shown to the customer as "Economy" when they don't pick specs (PLAN.md §3 step 4).
ECONOMY = {"layer_preset": "economy", "infill_pct": 15, "wall_count": 2, "supports": "auto",
           "orientation": "as_uploaded", "quantity": 1, "clean_supports": False, "multi_color": False,
           "use_embedded_3mf_settings": False}


def _canon(d: dict) -> str:
    return json.dumps(d, sort_keys=True, separators=(",", ":"), default=str)


def spec_hash(spec: dict) -> str:
    return hashlib.sha256(_canon({k: spec.get(k) for k in SPEC_FIELDS}).encode()).hexdigest()[:32]


ECONOMY_MATERIAL_KEY = "economy_material_id"  # config key; same name in web/src/lib/settings.ts


def economy_material(offered: list[dict], cfg: dict) -> dict | None:
    """The material Economy quotes use.

    `offered` is materials_in_stock() (cheapest first). The owner's choice in Prices & settings wins
    while that material is offered; otherwise (unset, out of stock, retired) the cheapest is used.
    Mirrors economyMaterial() in web/src/lib/settings.ts.
    """
    chosen = cfg.get(ECONOMY_MATERIAL_KEY)
    if chosen:
        for m in offered:
            if str(m["id"]) == str(chosen):
                return m
    return offered[0] if offered else None


def economy_spec(material_id: str, needs_rotation: bool = False) -> dict:
    spec = dict(ECONOMY, material_id=material_id, is_economy_default=True)
    if needs_rotation:  # filter says it only fits rotated (metrics.fit == "rotated")
        spec["orientation"] = "auto"
    spec["spec_hash"] = spec_hash(spec)
    return spec


def process_overrides(spec: dict, profile_overrides: dict | None = None) -> dict:
    """Bambu process keys for this spec, on top of the slicer_profiles row's own overrides."""
    out = dict(profile_overrides or {})
    out["sparse_infill_density"] = f"{int(spec['infill_pct'])}%"
    if int(spec["infill_pct"]) >= 100:
        # Bambu Studio 2.9.2.62 rejects 100% sparse infill with its default "grid" pattern (and
        # rectilinear/crosshatch) as an invalid parameter (exit -18); zig-zag is the one it accepts.
        out["sparse_infill_pattern"] = "zig-zag"
    out["wall_loops"] = str(int(spec["wall_count"]))
    supports = spec.get("supports", "auto")
    if supports == "none":
        out["enable_support"] = "0"
    else:
        out["enable_support"] = "1"
        out["support_type"] = "tree(auto)" if supports == "tree" else "normal(auto)"
    return out


def slice_key(upload_id: str, scale: float, machine: str, process: str, filament: str,
              overrides: dict, orient: bool) -> str:
    """Identity of a slice, ignoring quantity: equal keys give equal grams and time."""
    return hashlib.sha256(_canon({"u": upload_id, "s": scale, "m": machine, "p": process, "f": filament,
                                  "o": overrides, "r": orient}).encode()).hexdigest()[:32]

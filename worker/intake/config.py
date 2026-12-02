"""Filter thresholds. Defaults match PLAN.md section 5; at runtime they come from the
`config` table (keys `filter.<field>`) via FilterConfig.from_config()."""
from __future__ import annotations

from dataclasses import dataclass, fields


@dataclass(frozen=True)
class FilterConfig:
    allowed_types: tuple[str, ...] = ("stl", "3mf", "obj")
    max_file_mb: float = 100.0
    max_triangles: int = 2_000_000
    # X2D extruder 1 (Phase 0: 256 x 256 x 261). Dual-nozzle volume (235.5 x 256 x 256) applies
    # only when both nozzles are used, which the POC can't do yet (KNOWN_BUGS KB-1).
    build_volume_mm: tuple[float, float, float] = (256.0, 256.0, 261.0)
    inch_max_dim_mm: float = 10.0  # largest dimension below this -> probably inches
    micrometer_min_dim_mm: float = 1000.0  # largest dimension above this -> probably micrometers
    zero_extent_mm: float = 0.01  # any dimension thinner than this -> zero volume
    zero_volume_mm3: float = 0.001
    min_wall_mm: float = 0.8
    thin_wall_samples: int = 4000
    thin_wall_fraction: float = 0.02  # warn if more than this share of the surface is thinner than min_wall_mm
    overhang_angle_deg: float = 45.0  # down-facing surfaces tilted further than this from vertical need support
    overhang_area_mm2: float = 200.0
    bed_tolerance_mm: float = 0.1  # faces this close to the lowest point count as sitting on the bed
    min_base_contact_mm2: float = 25.0
    max_height_to_base: float = 8.0  # height / sqrt(contact area) above this -> tipping risk
    self_intersection_max_triangles: int = 1_000_000  # skip the check above this (time); recorded in metrics
    thin_wall_max_triangles_no_embree: int = 50_000

    @classmethod
    def from_config(cls, rows: dict) -> "FilterConfig":
        """Build from config-table rows: {'filter.max_file_mb': 100, ...}. Unknown keys are ignored."""
        names = {f.name: f for f in fields(cls)}
        kwargs = {}
        for key, value in rows.items():
            if not key.startswith("filter."):
                continue
            name = key[len("filter."):]
            if name in names:
                kwargs[name] = tuple(value) if isinstance(value, list) else value
        return cls(**kwargs)

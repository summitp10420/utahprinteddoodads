"""Finding codes. These strings are stored in filter_findings.code; never rename one."""
from __future__ import annotations

REJECT = "reject"
WARN = "warn"

# REJECT
BAD_FILE_TYPE = "bad_file_type"
UNPARSEABLE = "unparseable"
FILE_TOO_LARGE = "file_too_large"
TOO_MANY_TRIANGLES = "too_many_triangles"
ZERO_OR_NEGATIVE_VOLUME = "zero_or_negative_volume"
EXCEEDS_BUILD_VOLUME = "exceeds_build_volume"
SLICER_FAILED = "slicer_failed"  # set by the worker after slicing (Phase 3), not by this library
UNMAPPABLE_FILAMENT = "unmappable_filament"

# WARN (all need the customer's "I accept")
UNITS_SUSPECT_INCHES = "units_suspect_inches"
UNITS_SUSPECT_MICROMETERS = "units_suspect_micrometers"
NOT_WATERTIGHT_SLICER_OK = "not_watertight_slicer_ok"
INCONSISTENT_NORMALS = "inconsistent_normals"
SELF_INTERSECTIONS = "self_intersections"
MULTIPLE_BODIES = "multiple_bodies"
THIN_WALLS = "thin_walls"
LARGE_OVERHANG_AREA = "large_overhang_area"
SMALL_BASE_CONTACT = "small_base_contact"
MULTI_COLOR_NOT_SUPPORTED = "multi_color_not_supported"  # 3MF with >1 filament used; see KNOWN_BUGS KB-1

SEVERITY = {
    BAD_FILE_TYPE: REJECT, UNPARSEABLE: REJECT, FILE_TOO_LARGE: REJECT, TOO_MANY_TRIANGLES: REJECT,
    ZERO_OR_NEGATIVE_VOLUME: REJECT, EXCEEDS_BUILD_VOLUME: REJECT, SLICER_FAILED: REJECT,
    UNMAPPABLE_FILAMENT: REJECT,
    UNITS_SUSPECT_INCHES: WARN, UNITS_SUSPECT_MICROMETERS: WARN, NOT_WATERTIGHT_SLICER_OK: WARN,
    INCONSISTENT_NORMALS: WARN, SELF_INTERSECTIONS: WARN, MULTIPLE_BODIES: WARN, THIN_WALLS: WARN,
    LARGE_OVERHANG_AREA: WARN, SMALL_BASE_CONTACT: WARN, MULTI_COLOR_NOT_SUPPORTED: WARN,
}

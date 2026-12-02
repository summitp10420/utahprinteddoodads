"""Generate test STLs for the Phase 0 slicer spike.

Usage:
    python spike/make_test_models.py [--out spike/out/models]

All dimensions are millimetres. These models only exercise the slicer; the
Phase 1 intake-filter corpus lives in worker/tests/corpus/.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import trimesh

HERE = Path(__file__).resolve().parent
DEFAULT_OUT = HERE / "out" / "models"


def _box(x: float, y: float, z: float, at=(0.0, 0.0, 0.0)) -> trimesh.Trimesh:
    """Axis-aligned box whose minimum corner sits at `at`."""
    m = trimesh.creation.box(extents=(x, y, z))
    m.apply_translation((at[0] + x / 2, at[1] + y / 2, at[2] + z / 2))
    return m


def overhang_t() -> trimesh.Trimesh:
    """A 'T': 10x10x30 column with a 50x10x5 slab on top. The slab arms are
    unsupported 20 mm overhangs, so supports change grams and time."""
    column = _box(10, 10, 30, at=(20, 0, 0))
    slab = _box(50, 10, 5, at=(0, 0, 30))
    return trimesh.boolean.union([column, slab])


def build_models() -> dict[str, trimesh.Trimesh]:
    two_cubes = trimesh.util.concatenate([_box(15, 15, 15), _box(15, 15, 15, at=(30, 0, 0))])
    return {
        # Core case: quick, predictable.
        "cube_20mm.stl": _box(20, 20, 20),
        # Needs supports.
        "overhang_t.stl": overhang_t(),
        # Bigger print, for timing.
        "cylinder_d30_h80.stl": trimesh.creation.cylinder(radius=15, height=80, sections=128),
        # A 1 mm cube: what a 1-inch cube exported in inches looks like.
        "tiny_inch_cube.stl": _box(1, 1, 1),
        # Two separate bodies in one file.
        "two_bodies.stl": two_cubes,
        # ~327k triangles, 16 MB: slicer timing on a heavy mesh.
        "sphere_327k.stl": trimesh.creation.icosphere(subdivisions=7, radius=40),
        # Larger than the build volume in every orientation: should fail.
        "too_big_300mm.stl": _box(300, 300, 300),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    for name, mesh in build_models().items():
        # Put every model's lowest point on z=0, as an STL "as uploaded" would be.
        mesh.apply_translation((0, 0, -mesh.bounds[0][2]))
        path = args.out / name
        mesh.export(path)
        ext = mesh.extents
        print(f"{name:24s} {ext[0]:7.2f} x {ext[1]:7.2f} x {ext[2]:7.2f} mm  "
              f"watertight={mesh.is_watertight} bodies={mesh.body_count}")
    print(f"Wrote models to {args.out}")


if __name__ == "__main__":
    main()

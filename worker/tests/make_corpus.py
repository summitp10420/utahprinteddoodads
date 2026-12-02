"""Generate the intake-filter test corpus into worker/tests/corpus/ (committed to git).

    python worker/tests/make_corpus.py

EXPECTED maps each file to (outcome, exact set of finding codes) for the default FilterConfig.
Re-run after changing a generator; the files are deterministic.
"""
from __future__ import annotations

import io
import json
import re
import zipfile
from pathlib import Path

import numpy as np
import trimesh

HERE = Path(__file__).resolve().parent
CORPUS = HERE / "corpus"

EXPECTED: dict[str, tuple[str, set[str]]] = {
    "good_cube_20mm.stl": ("pass", set()),
    "good_cylinder.obj": ("pass", set()),
    "inch_cube.stl": ("warn", {"units_suspect_inches"}),
    "micrometer_cube.stl": ("warn", {"units_suspect_micrometers"}),
    "too_big_300mm.stl": ("reject", {"exceeds_build_volume"}),
    "rod_diagonal_340mm.stl": ("pass", set()),
    "tall_rod_300mm.stl": ("warn", {"small_base_contact"}),
    "flat_square.stl": ("reject", {"zero_or_negative_volume"}),
    "open_box.stl": ("warn", {"not_watertight_slicer_ok"}),
    "inverted_cube.stl": ("warn", {"inconsistent_normals"}),
    "mixed_winding_cube.stl": ("warn", {"inconsistent_normals"}),
    "two_cubes.stl": ("warn", {"multiple_bodies"}),
    "hollow_cube.stl": ("pass", set()),
    "overlapping_boxes.stl": ("warn", {"self_intersections", "multiple_bodies"}),
    "thin_plate_0.5mm.stl": ("warn", {"thin_walls"}),
    "overhang_t.stl": ("warn", {"large_overhang_area"}),
    "needle.stl": ("warn", {"small_base_contact"}),
    "garbage.stl": ("reject", {"unparseable"}),
    "model.step": ("reject", {"bad_file_type"}),
    "plain.3mf": ("pass", set()),
    "project_pla.3mf": ("pass", set()),
    "project_petg.3mf": ("reject", {"unmappable_filament"}),
    "project_two_color.3mf": ("warn", {"multi_color_not_supported", "multiple_bodies"}),
    "empty.3mf": ("reject", {"unparseable"}),
}


def box(x, y, z, at=(0, 0, 0)) -> trimesh.Trimesh:
    m = trimesh.creation.box(extents=(x, y, z))
    m.apply_translation((at[0] + x / 2, at[1] + y / 2, at[2] + z / 2))
    return m


def on_bed(m: trimesh.Trimesh) -> trimesh.Trimesh:
    m.apply_translation((0, 0, -m.bounds[0][2]))
    return m


def flipped(m: trimesh.Trimesh, idx=None) -> trimesh.Trimesh:
    faces = m.faces.copy()
    sel = slice(None) if idx is None else idx
    faces[sel] = faces[sel][:, ::-1]
    return trimesh.Trimesh(m.vertices.copy(), faces, process=False)


def overhang_t() -> trimesh.Trimesh:
    return trimesh.boolean.union([box(10, 10, 30, at=(20, 0, 0)), box(50, 10, 5, at=(0, 0, 30))])


def meshes() -> dict[str, trimesh.Trimesh]:
    cube = box(20, 20, 20)
    hollow = trimesh.util.concatenate([cube, flipped(box(10, 10, 10, at=(5, 5, 5)))])
    open_box = trimesh.Trimesh(cube.vertices, cube.faces[cube.face_normals[:, 2] < 0.5], process=False)
    rod = box(340, 8, 8)
    return {
        "good_cube_20mm.stl": cube,
        "inch_cube.stl": box(1, 1, 1),  # a 1-inch cube exported in inches
        "micrometer_cube.stl": box(20000, 20000, 20000),  # a 20 mm cube exported in micrometres
        "too_big_300mm.stl": box(300, 300, 300),
        "rod_diagonal_340mm.stl": rod,  # only fits on the bed diagonal
        "tall_rod_300mm.stl": box(20, 20, 300),  # too tall standing; fits lying down
        "flat_square.stl": trimesh.Trimesh([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]],
                                           [[0, 1, 2], [0, 2, 3]], process=False),
        "open_box.stl": open_box,
        "inverted_cube.stl": flipped(cube),
        "mixed_winding_cube.stl": flipped(cube, [0, 1]),
        "two_cubes.stl": trimesh.util.concatenate([box(15, 15, 15), box(15, 15, 15, at=(30, 0, 0))]),
        "hollow_cube.stl": hollow,  # inner cavity: one part, not two
        "overlapping_boxes.stl": trimesh.util.concatenate([box(20, 20, 20), box(20, 20, 20, at=(10, 10, 0))]),
        "thin_plate_0.5mm.stl": box(40, 40, 0.5),
        "overhang_t.stl": overhang_t(),
        "needle.stl": on_bed(trimesh.creation.cylinder(radius=1.5, height=40, sections=48)),
    }


def _zi(name: str) -> zipfile.ZipInfo:
    """Fixed timestamp so regenerated 3MFs are byte-identical (no git noise)."""
    zi = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
    zi.compress_type = zipfile.ZIP_DEFLATED
    return zi


def write_3mf(path: Path, parts: list[trimesh.Trimesh], project: dict | None = None,
              extruders: list[int] | None = None) -> None:
    """A 3MF from trimesh, optionally with Bambu-style project metadata added."""
    scene = trimesh.Scene()
    for i, p in enumerate(parts):
        scene.add_geometry(p, geom_name=f"part{i + 1}")
    raw = scene.export(file_type="3mf")
    buf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(raw)) as zi, zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zo:
        for item in zi.infolist():
            data = zi.read(item.filename)
            if item.filename.endswith(".model"):  # trimesh writes random p:UUIDs
                n = iter(range(1, 10_000))
                data = re.sub(rb'UUID="[0-9a-f-]+"',
                              lambda _: b'UUID="00000000-0000-4000-8000-%012d"' % next(n), data)
            zo.writestr(_zi(item.filename), data)
        if project is not None:
            zo.writestr(_zi("Metadata/project_settings.config"), json.dumps(project, indent=1))
        if extruders:
            objs = "".join(f'  <object id="{i + 1}">\n    <metadata key="name" value="part{i + 1}"/>\n'
                           f'    <metadata key="extruder" value="{e}"/>\n  </object>\n'
                           for i, e in enumerate(extruders))
            zo.writestr(_zi("Metadata/model_settings.config"),
                        f'<?xml version="1.0" encoding="UTF-8"?>\n<config>\n{objs}</config>\n')
    path.write_bytes(buf.getvalue())


def main() -> None:
    CORPUS.mkdir(parents=True, exist_ok=True)
    for name, mesh in meshes().items():
        mesh.export(CORPUS / name)
    on_bed(trimesh.creation.cylinder(radius=15, height=40, sections=64)).export(CORPUS / "good_cylinder.obj")
    rng = np.random.default_rng(42)
    (CORPUS / "garbage.stl").write_bytes(rng.integers(0, 256, 5000, dtype=np.uint8).tobytes())
    (CORPUS / "model.step").write_text("ISO-10303-21;\nHEADER;\nENDSEC;\nEND-ISO-10303-21;\n")

    pla = {"filament_type": ["PLA"], "filament_settings_id": ["Bambu PLA Basic @BBL X2D 0.4 nozzle"],
           "filament_colour": ["#000000"]}
    petg = {"filament_type": ["PETG"], "filament_settings_id": ["Bambu PETG HF @BBL X2D 0.4 nozzle"],
            "filament_colour": ["#FF0000"]}
    two = {"filament_type": ["PLA", "PLA"], "filament_colour": ["#000000", "#FFFFFF"],
           "filament_settings_id": ["Bambu PLA Basic @BBL X2D 0.4 nozzle"] * 2}
    write_3mf(CORPUS / "plain.3mf", [box(20, 20, 20)])
    write_3mf(CORPUS / "project_pla.3mf", [box(20, 20, 20)], pla, [1])
    write_3mf(CORPUS / "project_petg.3mf", [box(20, 20, 20)], petg, [1])
    write_3mf(CORPUS / "project_two_color.3mf", [box(15, 15, 15), box(15, 15, 15, at=(30, 0, 0))], two, [1, 2])
    with zipfile.ZipFile(CORPUS / "empty.3mf", "w") as z:
        z.writestr(_zi("[Content_Types].xml"), '<?xml version="1.0"?><Types/>')

    missing = set(EXPECTED) - {p.name for p in CORPUS.iterdir()}
    assert not missing, missing
    print(f"Wrote {len(EXPECTED)} files to {CORPUS}")


if __name__ == "__main__":
    main()

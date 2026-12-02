from pathlib import Path

import make_test_models as mtm
import slice_spike as ss


def test_models_have_expected_shape():
    models = mtm.build_models()
    assert models["cube_20mm.stl"].extents.tolist() == [20, 20, 20]
    t = models["overhang_t.stl"]
    assert t.is_watertight and t.body_count == 1
    assert [round(v, 3) for v in t.extents] == [50, 10, 35]
    assert models["two_bodies.stl"].body_count == 2
    assert max(models["tiny_inch_cube.stl"].extents) == 1


def test_build_command_shape(tmp_path):
    case = ss.Case("x", "cube.stl", filaments=2, flags=["--arrange", "1"])
    cmd = ss.build_command(Path("bambu.exe"), case, Path("m.json"), Path("p.json"), Path("f.json"),
                           Path("cube.stl"), tmp_path)
    assert cmd[0] == "bambu.exe"
    assert cmd[cmd.index("--load-settings") + 1] == "m.json;p.json"
    assert cmd[cmd.index("--load-filaments") + 1] == "f.json;f.json"
    assert cmd[-3:] == ["--arrange", "1", "cube.stl"]


def test_case_ids_unique_and_models_exist():
    ids = [c.id for c in ss.CASES]
    assert len(ids) == len(set(ids))
    names = set(mtm.build_models())
    assert all(c.model in names for c in ss.CASES)
    assert all(c.preset in ss.prof.LAYER_PRESETS for c in ss.CASES)

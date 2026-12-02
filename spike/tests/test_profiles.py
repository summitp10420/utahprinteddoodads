import json

import pytest

import profiles as prof

MACHINE = "Bambu Lab X2D 0.4 nozzle"


def _w(root, kind, fname, data):
    p = root / kind / fname
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(data), encoding="utf-8")


@pytest.fixture
def tree(tmp_path):
    r = tmp_path / "BBL"
    _w(r, "machine", "fdm_machine_common.json",
       {"name": "fdm_machine_common", "type": "machine", "instantiation": "false",
        "printable_height": "250", "nozzle_diameter": ["0.4"]})
    _w(r, "machine", "Bambu Lab X2D 0.4 nozzle.json",
       {"name": MACHINE, "type": "machine", "inherits": "fdm_machine_common",
        "printable_area": ["0x0", "256x0", "256x256", "0x256"], "printable_height": "260"})
    _w(r, "machine", "Bambu Lab X2D.json", {"name": "Bambu Lab X2D", "type": "machine_model"})
    _w(r, "process", "fdm_process_common.json",
       {"name": "fdm_process_common", "type": "process", "instantiation": "false",
        "layer_height": "0.2", "wall_loops": "2"})
    _w(r, "process", "0.20mm Standard @BBL X2D.json",
       {"name": "0.20mm Standard @BBL X2D", "type": "process", "inherits": "fdm_process_common",
        "compatible_printers": [MACHINE]})
    _w(r, "process", "0.28mm Extra Draft @BBL X2D.json",
       {"name": "0.28mm Extra Draft @BBL X2D", "type": "process", "inherits": "fdm_process_common",
        "layer_height": "0.28", "compatible_printers": [MACHINE]})
    _w(r, "process", "0.20mm Standard @BBL X1C.json",
       {"name": "0.20mm Standard @BBL X1C", "type": "process", "inherits": "fdm_process_common",
        "compatible_printers": ["Bambu Lab X1 Carbon 0.4 nozzle"]})
    _w(r, "filament", "Bambu PLA Basic @base.json",
       {"name": "Bambu PLA Basic @base", "type": "filament", "instantiation": "false",
        "filament_density": ["1.26"]})
    _w(r, "filament", "Bambu PLA Basic @BBL X2D.json",
       {"name": "Bambu PLA Basic @BBL X2D", "type": "filament", "inherits": "Bambu PLA Basic @base",
        "compatible_printers": [MACHINE]})
    return r


def test_machines_skips_models_and_matches_nozzle(tree):
    idx = prof.ProfileIndex.scan(tree)
    assert idx.machines("X2D", "0.4") == [MACHINE]
    assert idx.machines("X2D", "0.6") == []


def test_flatten_child_overrides_parent(tree):
    idx = prof.ProfileIndex.scan(tree)
    m = idx.flatten("machine", MACHINE)
    assert m["printable_height"] == "260"
    assert m["nozzle_diameter"] == ["0.4"]
    assert "inherits" not in m
    assert m["name"] == MACHINE


def test_find_process_and_filament(tree):
    idx = prof.ProfileIndex.scan(tree)
    assert idx.find_process(MACHINE, "standard_020") == "0.20mm Standard @BBL X2D"
    assert idx.find_process(MACHINE, "draft_028") == "0.28mm Extra Draft @BBL X2D"
    assert idx.find_process(MACHINE, "fine_012") is None
    assert idx.find_filament(MACHINE) == "Bambu PLA Basic @BBL X2D"


def test_cycle_detected(tmp_path):
    r = tmp_path / "BBL"
    _w(r, "process", "a.json", {"name": "a", "inherits": "b"})
    _w(r, "process", "b.json", {"name": "b", "inherits": "a"})
    idx = prof.ProfileIndex.scan(r)
    with pytest.raises(ValueError):
        idx.flatten("process", "a")


def test_export_writes_manifest(tree, tmp_path):
    idx = prof.ProfileIndex.scan(tree)
    out = tmp_path / "out"
    written = prof.export(idx, MACHINE, out)
    assert set(written) == {"machine", "process_standard_020", "process_draft_028", "filament_pla_basic"}
    flat = json.loads(written["filament_pla_basic"].read_text())
    assert flat["filament_density"] == ["1.26"]
    assert (out / "manifest.json").exists()

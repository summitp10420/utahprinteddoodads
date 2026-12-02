import zipfile

import pytest

import parse_outputs as po

SLICE_INFO = """<?xml version="1.0" encoding="UTF-8"?>
<config>
  <header><header_item key="X-BBL-Client-Version" value="02.09.02.62"/></header>
  <plate>
    <metadata key="index" value="1"/>
    <metadata key="prediction" value="1834"/>
    <metadata key="weight" value="6.42"/>
    <metadata key="support_used" value="true"/>
    <object identify_id="7" name="overhang_t.stl" skipped="false"/>
    <filament id="1" type="PLA" color="#000000" used_m="2.13" used_g="6.42"/>
    <warning msg="bed_temperature_too_high_than_filament" level="1" error_code="1000C001"/>
  </plate>
</config>"""

GCODE = """; HEADER_BLOCK_START
; model printing time: 28m 10s; total estimated time: 30m 34s
; total filament weight [g] : 6.42
; HEADER_BLOCK_END
M83
; FEATURE: Outer wall
G1 X1 Y1 E10
G1 E-0.8 F1800
G1 E0.8 F1800
; FEATURE: Support
G1 X2 Y2 E5
; FEATURE: Prime tower
G1 X3 Y3 E2
"""


def test_parse_duration():
    assert po.parse_duration("1d 2h 3m 4s") == 93784
    assert po.parse_duration("28m 10s") == 1690
    assert po.parse_duration("45s") == 45
    assert po.parse_duration("") is None


def test_parse_slice_info():
    plates = po.parse_slice_info(SLICE_INFO)
    assert len(plates) == 1
    p = plates[0]
    assert p["prediction_s"] == 1834
    assert p["weight_g"] == pytest.approx(6.42)
    assert p["filaments"][0]["used_g"] == pytest.approx(6.42)
    assert p["objects"][0]["name"] == "overhang_t.stl"
    assert p["warnings"][0]["error_code"] == "1000C001"


def test_gcode_header():
    h = po.parse_gcode_header(GCODE)
    assert h["model_printing_time_s"] == 1690
    assert h["total_estimated_time_s"] == 1834
    assert h["total_filament_g"] == pytest.approx(6.42)


def test_feature_extrusion_relative_cancels_retracts():
    f = po.feature_extrusion_mm(GCODE)
    assert f["Outer wall"] == pytest.approx(10)
    assert f["Support"] == pytest.approx(5)
    assert f["Prime tower"] == pytest.approx(2)


def test_feature_extrusion_absolute_with_reset():
    g = "M82\n;TYPE:Perimeter\nG1 X1 E5\nG1 X2 E8\nG92 E0\n;TYPE:Support material\nG1 X3 E4\n"
    f = po.feature_extrusion_mm(g)
    assert f["Perimeter"] == pytest.approx(8)
    assert f["Support material"] == pytest.approx(4)


def test_split_model_support():
    s = po.split_model_support({"Outer wall": 1000.0, "Support": 500.0, "Prime tower": 100.0})
    # 1000 mm of 1.75 mm PLA = 2.405 cm^3 * 1.24 = 2.98 g
    assert s["model_g"] == pytest.approx(2.983, abs=0.01)
    assert s["support_g"] == pytest.approx(1.491, abs=0.01)
    assert s["waste_g"] == pytest.approx(0.298, abs=0.01)


def test_read_and_summarize_3mf(tmp_path):
    path = tmp_path / "result.3mf"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("Metadata/slice_info.config", SLICE_INFO)
        z.writestr("Metadata/plate_1.gcode", GCODE)
    s = po.summarize(po.read_3mf(path))
    assert s["plates"] == 1
    assert s["print_time_s"] == 1834
    assert s["grams_total"] == pytest.approx(6.42)
    assert s["gcode_split_g"]["support_g"] > 0
    assert len(s["warnings"]) == 1


def test_summarize_falls_back_to_gcode_header(tmp_path):
    path = tmp_path / "noinfo.3mf"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("Metadata/plate_1.gcode", GCODE)
    s = po.summarize(po.read_3mf(path))
    assert s["print_time_s"] == 1834
    assert s["grams_total"] == pytest.approx(6.42)


RESULT_JSON = {
    "error_string": "Success.", "return_code": 0,
    "sliced_plates": [{
        "id": 1, "total_predication": 827.9, "main_predication": 490.3,
        "filaments": [{"id": 1, "filament_id": "GFA00", "total_used_g": 3.6563}],
        "objects": [{"name": "cube", "bbox": {"width": 20.0, "depth": 21.0, "height": 22.0, "x": 1, "y": 2, "z": 0}}],
        "feature_type_times": {"Outer wall": 106.2}, "warning_message": "",
    }],
}


def test_parse_result_json():
    r = po.parse_result_json(RESULT_JSON)
    assert r["return_code"] == 0 and r["error"] == "Success."
    assert r["grams_total"] == 3.6563
    assert r["print_time_s"] == 827.9
    assert r["plates"][0]["model_time_s"] == 490.3
    assert r["plates"][0]["objects"][0]["size_mm"] == [20.0, 21.0, 22.0]


def test_parse_result_json_failure():
    r = po.parse_result_json({"error_string": "One of the plate is empty", "return_code": -50})
    assert r["return_code"] == -50 and r["plates"] == [] and r["grams_total"] is None


MODEL_SETTINGS = """<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate><metadata key="plater_id" value="1"/>
    <model_instance><metadata key="object_id" value="2"/></model_instance>
    <model_instance><metadata key="object_id" value="4"/></model_instance>
  </plate>
  <plate><metadata key="plater_id" value="2"/>
    <model_instance><metadata key="object_id" value="6"/></model_instance>
  </plate>
</config>"""


def test_instances_per_plate(tmp_path):
    path = tmp_path / "a.3mf"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("Metadata/model_settings.config", MODEL_SETTINGS)
    assert po.instances_per_plate(path) == [2, 1]


def test_summarize_keeps_zero_weight():
    info = {"plates": [{"prediction_s": 324.0, "weight_g": 0.0, "warnings": []}], "gcode": {}}
    assert po.summarize(info)["grams_total"] == 0.0

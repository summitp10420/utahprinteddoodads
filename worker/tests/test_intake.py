import json
import shutil
import zipfile

import pytest

from intake import FilterConfig, analyze_file, codes
from intake.checks import _rect_fits, fits
from make_corpus import CORPUS, EXPECTED

# ------------------------------------------------------------------ corpus: one case per rule


@pytest.mark.parametrize("name", sorted(EXPECTED))
def test_corpus(name):
    outcome, expected_codes = EXPECTED[name]
    r = analyze_file(CORPUS / name)
    assert set(r.codes()) == expected_codes, r.to_dict()
    assert r.outcome == outcome


def test_every_filter_rule_has_a_corpus_case():
    covered = set().union(*(c for _, c in EXPECTED.values()))
    # slicer_failed is set by the worker after slicing; file_too_large / too_many_triangles are
    # tested with config overrides below (real files would be 100 MB+).
    not_in_corpus = {codes.SLICER_FAILED, codes.FILE_TOO_LARGE, codes.TOO_MANY_TRIANGLES}
    assert set(codes.SEVERITY) - not_in_corpus <= covered


def test_corpus_files_are_current():
    assert {p.name for p in CORPUS.iterdir()} == set(EXPECTED)


# ------------------------------------------------------------------ limits via config


def test_file_too_large():
    r = analyze_file(CORPUS / "good_cube_20mm.stl", FilterConfig(max_file_mb=0.0001))
    assert r.codes() == [codes.FILE_TOO_LARGE] and r.outcome == "reject"


def test_too_many_triangles_binary_stl_header():
    r = analyze_file(CORPUS / "good_cube_20mm.stl", FilterConfig(max_triangles=10))
    assert r.codes() == [codes.TOO_MANY_TRIANGLES]
    assert r.findings[0].details["triangle_count"] == 12


def test_too_many_triangles_after_load():
    r = analyze_file(CORPUS / "good_cylinder.obj", FilterConfig(max_triangles=10))
    assert r.codes() == [codes.TOO_MANY_TRIANGLES]


def test_bad_extension_case_insensitive(tmp_path):
    p = tmp_path / "CUBE.STL"
    shutil.copy(CORPUS / "good_cube_20mm.stl", p)
    assert analyze_file(p).outcome == "pass"


def test_3mf_that_is_not_a_zip(tmp_path):
    p = tmp_path / "fake.3mf"
    p.write_text("not a zip")
    assert analyze_file(p).codes() == [codes.UNPARSEABLE]


# ------------------------------------------------------------------ units and rescale


def test_inch_offer_details():
    f = analyze_file(CORPUS / "inch_cube.stl").findings[0]
    assert f.details["suggested_scale"] == 25.4
    assert f.details["scaled_bbox_mm"] == [25.4, 25.4, 25.4]
    assert f.details["scaled_fits"] is True
    assert f.requires_acceptance


def test_accepted_rescale_passes():
    r = analyze_file(CORPUS / "inch_cube.stl", scale=25.4)
    assert r.outcome == "pass"
    assert r.metrics["bbox_mm"] == [25.4, 25.4, 25.4] and r.metrics["scale_applied"] == 25.4
    assert analyze_file(CORPUS / "micrometer_cube.stl", scale=0.001).outcome == "pass"


def test_declined_rescale_runs_printability_checks():
    r = analyze_file(CORPUS / "inch_cube.stl", units_confirmed=True)
    assert r.codes() == [codes.SMALL_BASE_CONTACT]


def test_units_warning_skips_printability_checks():
    r = analyze_file(CORPUS / "inch_cube.stl")
    assert r.metrics["printability_skipped"] == "units_unconfirmed"
    assert "overhang_area_mm2" not in r.metrics


def test_micrometer_file_too_big_even_rescaled_is_rejected(tmp_path):
    import trimesh
    p = tmp_path / "huge.stl"
    trimesh.creation.box(extents=(400_000, 10_000, 10_000)).export(p)  # 400 mm after x0.001
    r = analyze_file(p)
    assert codes.EXCEEDS_BUILD_VOLUME in r.codes() and r.outcome == "reject"


# ------------------------------------------------------------------ metrics


def test_metrics_for_good_cube():
    m = analyze_file(CORPUS / "good_cube_20mm.stl").metrics
    assert m["bbox_mm"] == [20.0, 20.0, 20.0]
    assert m["volume_mm3"] == 8000.0
    assert m["watertight"] and m["winding_consistent"] and not m["inverted"]
    assert m["body_count"] == 1 and m["self_intersecting_faces"] == 0
    assert m["base_contact_mm2"] == 400.0 and m["overhang_area_mm2"] == 0.0
    assert m["fits_as_uploaded"] and m["fit"] == "as_uploaded"
    assert m["triangle_count"] == 12 and m["file_type"] == "stl"


def test_fit_metrics():
    assert analyze_file(CORPUS / "rod_diagonal_340mm.stl").metrics["fit"] == "rotated"
    assert analyze_file(CORPUS / "tall_rod_300mm.stl").metrics["fits_as_uploaded"] is False


def test_hollow_cube_is_one_body_with_cavity_volume():
    m = analyze_file(CORPUS / "hollow_cube.stl").metrics
    assert m["body_count"] == 1 and m["shell_count"] == 2 and m["volume_mm3"] == 7000.0


def test_inverted_cube_still_measures_correctly():
    m = analyze_file(CORPUS / "inverted_cube.stl").metrics
    assert m["inverted"] and m["volume_mm3"] == 8000.0 and m["base_contact_mm2"] == 400.0


def test_3mf_project_metadata():
    m = analyze_file(CORPUS / "project_two_color.3mf").metrics
    assert m["has_embedded_settings"] and m["used_filament_indices"] == [1, 2]
    assert m["filament_mapping"] == {"1": "PLA", "2": "PLA"}
    assert analyze_file(CORPUS / "plain.3mf").metrics.get("has_embedded_settings") is False


def test_unmappable_uses_given_materials():
    stock = [{"type": "PETG", "in_stock": True}, {"type": "PLA", "in_stock": False}]
    assert analyze_file(CORPUS / "project_petg.3mf", materials=stock).outcome == "pass"
    assert analyze_file(CORPUS / "project_pla.3mf", materials=stock).codes() == [codes.UNMAPPABLE_FILAMENT]


def test_custom_gcode_flag(tmp_path):
    p = tmp_path / "pause.3mf"
    shutil.copy(CORPUS / "project_pla.3mf", p)
    assert analyze_file(p).metrics["has_custom_gcode"] is False
    with zipfile.ZipFile(p, "a") as z:
        z.writestr("Metadata/custom_gcode_per_layer.xml", "<custom_gcodes_per_layer/>")
    assert analyze_file(p).metrics["has_custom_gcode"] is True


# ------------------------------------------------------------------ result shape / config


def test_result_serializes_to_schema_shape():
    r = analyze_file(CORPUS / "overhang_t.stl")
    d = json.loads(json.dumps(r.to_dict()))
    assert d["outcome"] == "warn" and d["filter_version"] and d["duration_ms"] >= 0
    f = d["findings"][0]
    assert set(f) == {"code", "severity", "message", "details", "requires_acceptance"}
    assert f["severity"] == "warn" and f["requires_acceptance"] is True


def test_reject_findings_need_no_acceptance():
    f = analyze_file(CORPUS / "too_big_300mm.stl").findings[0]
    assert f.severity == "reject" and not f.requires_acceptance


def test_config_from_rows():
    cfg = FilterConfig.from_config({"filter.max_file_mb": 50, "filter.build_volume_mm": [200, 200, 200],
                                    "markup": 1.2, "filter.not_a_field": 1})
    assert cfg.max_file_mb == 50 and cfg.build_volume_mm == (200, 200, 200)
    assert cfg.max_triangles == FilterConfig().max_triangles


def test_build_volume_from_config():
    cfg = FilterConfig(build_volume_mm=(15, 15, 15))
    assert analyze_file(CORPUS / "good_cube_20mm.stl", cfg).codes() == [codes.EXCEEDS_BUILD_VOLUME]


def test_fit_helpers():
    assert fits([300, 10, 10], [256, 256, 400])
    assert not fits([300, 10, 10], [256, 256, 261])
    assert _rect_fits(340, 8, 256, 256) and not _rect_fits(370, 8, 256, 256)

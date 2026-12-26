"""Worker tests: handlers and loop against an in-memory repo, slicing with the real Bambu Studio CLI."""
from __future__ import annotations

import zipfile
from pathlib import Path

import pytest

from memory_repo import MemoryRepo
from make_corpus import CORPUS
from updworker import specs
from updworker.bambu import BambuSlicer, SliceError, SliceJob, support_fraction
from updworker.handlers import Context, handle_filter, handle_slice
from updworker.loop import Runner
from updworker.settings import Settings

BAMBU = Settings().bambu_exe
needs_bambu = pytest.mark.skipif(not BAMBU.exists(), reason="Bambu Studio not installed")


@pytest.fixture(scope="module")
def slicer(tmp_path_factory):
    s = Settings()
    return BambuSlicer(s.bambu_exe, s.bambu_profiles, tmp_path_factory.mktemp("work"), timeout_s=300)


@pytest.fixture
def env(tmp_path, slicer):
    repo = MemoryRepo(tmp_path / "storage")
    ctx = Context(repo=repo, slicer=slicer, work_dir=tmp_path / "work")
    settings = Settings(worker_id="test-worker", work_dir=tmp_path / "work")
    return repo, ctx, Runner(settings, repo, ctx, "2.9.2.62")


def run_queue(runner: Runner, limit: int = 20) -> int:
    n = 0
    while n < limit and runner.run_one():
        n += 1
    return n


# ------------------------------------------------------------------ pure logic

def test_spec_hash_is_stable_for_web_parity():
    spec = {"material_id": "00000000-0000-0000-0000-000000000001", "layer_preset": "standard_020",
            "infill_pct": 15, "wall_count": 2, "supports": "auto", "orientation": "as_uploaded", "quantity": 1,
            "clean_supports": False, "multi_color": False, "use_embedded_3mf_settings": False,
            "is_economy_default": True, "ignored": "x"}
    # Golden value: the web app's implementation must produce the same string.
    assert specs.spec_hash(spec) == specs.spec_hash({k: spec[k] for k in specs.SPEC_FIELDS})
    assert specs._canon({k: spec[k] for k in specs.SPEC_FIELDS}) == (
        '{"clean_supports":false,"infill_pct":15,"layer_preset":"standard_020",'
        '"material_id":"00000000-0000-0000-0000-000000000001","multi_color":false,"orientation":"as_uploaded",'
        '"quantity":1,"supports":"auto","use_embedded_3mf_settings":false,"wall_count":2}')
    assert specs.spec_hash(spec) == "8dba948da63da9cf9c7212cf2822ba51"


def test_process_overrides():
    base = {"infill_pct": 40, "wall_count": 4}
    assert specs.process_overrides({**base, "supports": "none"}) == {
        "sparse_infill_density": "40%", "wall_loops": "4", "enable_support": "0"}
    assert specs.process_overrides({**base, "supports": "tree"})["support_type"] == "tree(auto)"
    assert specs.process_overrides({**base, "supports": "auto"})["support_type"] == "normal(auto)"
    assert specs.process_overrides({**base, "supports": "auto"}, {"brim_type": "no_brim"})["brim_type"] == "no_brim"
    assert "sparse_infill_pattern" not in specs.process_overrides({**base, "supports": "none"})
    full = specs.process_overrides({"infill_pct": 100, "wall_count": 2, "supports": "none"})
    assert full["sparse_infill_pattern"] == "zig-zag"  # Bambu rejects 100% grid (exit -18)


@needs_bambu
def test_full_infill_slices(slicer):
    over = specs.process_overrides({"infill_pct": 100, "wall_count": 2, "supports": "auto"})
    out = slicer.slice(SliceJob(model=CORPUS / "good_cube_20mm.stl", machine="Bambu Lab X2D 0.4 nozzle",
                                process="0.24mm Standard @BBL X2D", filament="Bambu PLA Basic @BBL X2D 0.4 nozzle",
                                process_overrides=over))
    assert out.grams_total > 9  # solid 20 mm cube ~9.9 g


def test_economy_spec():
    e = specs.economy_spec("m1")
    assert e["layer_preset"] == "economy" and e["is_economy_default"] and e["orientation"] == "as_uploaded"
    assert specs.economy_spec("m1", needs_rotation=True)["orientation"] == "auto"
    assert e["spec_hash"] == specs.spec_hash(e)


def test_support_fraction():
    assert support_fraction({"Outer wall": 75.0, "Support": 25.0, "unknown": -1.0}) == 0.25
    assert support_fraction({}) == 0.0


# ------------------------------------------------------------------ filter handler (no slicing)

def test_filter_reject_stops_there(env):
    repo, ctx, runner = env
    up = repo.add_upload(CORPUS / "too_big_300mm.stl")
    repo.enqueue_task("filter", up["id"])
    run_queue(runner)
    u = repo.get_upload(up["id"])
    assert u["status"] == "rejected" and u["bbox_mm"] == [300.0, 300.0, 300.0]
    assert not repo.t["spec_selections"] and not repo.tasks(kind="slice")
    fr = repo.latest_filter_result(up["id"])
    assert fr["outcome"] == "reject"
    codes = [f["code"] for f in repo.t["filter_findings"].values()]
    assert codes == ["exceeds_build_volume"]


def test_filter_units_question_waits_then_rescale(env):
    repo, ctx, runner = env
    up = repo.add_upload(CORPUS / "inch_cube.stl")
    repo.enqueue_task("filter", up["id"])
    run_queue(runner, limit=1)
    u = repo.get_upload(up["id"])
    assert u["status"] == "awaiting_acceptance" and u["original_units_guess"] == "inch"
    assert not repo.tasks(kind="slice")
    # Customer accepts x25.4: the web app sets scale_applied and re-queues the filter.
    repo.update_upload(up["id"], {"scale_applied": 25.4})
    repo.enqueue_task("filter", up["id"])
    run_queue(runner, limit=1)
    u = repo.get_upload(up["id"])
    assert u["status"] == "ready_to_slice" and u["bbox_mm"] == [25.4, 25.4, 25.4]
    assert len(repo.tasks(kind="slice", status="pending")) == 1


def test_filter_declined_rescale_proceeds(env):
    repo, ctx, runner = env
    up = repo.add_upload(CORPUS / "inch_cube.stl")
    repo.enqueue_task("filter", up["id"])
    run_queue(runner, limit=1)
    repo.update_upload(up["id"], {"original_units_guess": "mm"})  # "it really is 1 mm"
    repo.enqueue_task("filter", up["id"])
    run_queue(runner, limit=1)
    assert repo.get_upload(up["id"])["status"] == "ready_to_slice"


# ------------------------------------------------------------------ full pipeline with real slicing

@needs_bambu
def test_cube_filter_then_economy_slice(env):
    repo, ctx, runner = env
    up = repo.add_upload(CORPUS / "good_cube_20mm.stl")
    repo.enqueue_task("filter", up["id"])
    assert run_queue(runner) == 2  # filter, then the economy slice it queued
    u = repo.get_upload(up["id"])
    assert u["status"] == "sliced"
    spec = next(iter(repo.t["spec_selections"].values()))
    assert spec["is_economy_default"] and spec["layer_preset"] == "economy"
    sl = repo.find_slice(spec["id"])
    assert sl["status"] == "succeeded"
    assert 3.0 < float(sl["grams_total"]) < 4.5 and 600 < sl["print_time_s"] < 1200
    assert sl["grams_support"] == 0 and sl["bbox_mm"] == [20.0, 20.0, 20.0]
    assert 80 <= sl["max_per_plate"] <= 140  # Phase 0: 110 cubes of 20 mm
    s = sl["settings_used"]
    assert s["process"] == "0.24mm Standard @BBL X2D" and s["slicer_version"] == "2.9.2.62"
    assert s["layer_height_mm"] == 0.24 and s["supports"] == "auto"
    sliced = repo.storage / "sliced" / sl["sliced_3mf_path"]
    assert zipfile.is_zipfile(sliced)
    assert all(t["status"] == "done" for t in repo.t["worker_tasks"].values())


@needs_bambu
def test_customer_spec_supports_and_reuse(env, slicer):
    repo, ctx, runner = env
    up = repo.add_upload(CORPUS / "overhang_t.stl", status="ready_to_slice")
    mat = repo.materials_in_stock()[0]["id"]
    base = {"material_id": mat, "layer_preset": "standard_020", "infill_pct": 15, "wall_count": 2,
            "supports": "tree", "orientation": "as_uploaded", "quantity": 1, "clean_supports": False,
            "multi_color": False, "use_embedded_3mf_settings": False}
    s1 = repo.insert_spec({"upload_id": up["id"], **base, "spec_hash": specs.spec_hash(base)})
    q5 = {**base, "quantity": 5}
    s2 = repo.insert_spec({"upload_id": up["id"], **q5, "spec_hash": specs.spec_hash(q5)})

    calls = []
    real = slicer.slice
    slicer.slice = lambda job: calls.append(job) or real(job)
    try:
        repo.enqueue_task("slice", up["id"], s1["id"])
        repo.enqueue_task("slice", up["id"], s2["id"])
        run_queue(runner)
    finally:
        slicer.slice = real
    a, b = repo.find_slice(s1["id"]), repo.find_slice(s2["id"])
    assert len(calls) == 1, "quantity-only change must reuse the slice"
    assert a["status"] == b["status"] == "succeeded"
    assert a["grams_total"] == b["grams_total"] and b["settings_used"]["reused_from"] == a["id"]
    assert float(a["grams_support"]) > 0.5  # tree supports under the T's arms (Phase 0: ~1.37 g)
    assert a["settings_used"]["overrides"]["support_type"] == "tree(auto)"


@needs_bambu
def test_3mf_upload_and_rescaled_upload_slice(env):
    repo, ctx, runner = env
    up3 = repo.add_upload(CORPUS / "project_pla.3mf")
    upin = repo.add_upload(CORPUS / "inch_cube.stl", scale_applied=25.4, original_units_guess="inch")
    repo.enqueue_task("filter", up3["id"])
    repo.enqueue_task("filter", upin["id"])
    run_queue(runner)
    for up, size in ((up3, 20.0), (upin, 25.4)):
        assert repo.get_upload(up["id"])["status"] == "sliced"
        spec = next(s for s in repo.t["spec_selections"].values() if s["upload_id"] == up["id"])
        assert repo.find_slice(spec["id"])["bbox_mm"] == [size, size, size]


@needs_bambu
def test_slicer_failure_marks_slice_failed_without_retry(env):
    repo, ctx, runner = env
    up = repo.add_upload(CORPUS / "too_big_300mm.stl", status="ready_to_slice")  # skip the filter on purpose
    e = specs.economy_spec(repo.materials_in_stock()[0]["id"])
    spec = repo.insert_spec({"upload_id": up["id"], **e})
    repo.enqueue_task("slice", up["id"], spec["id"])
    run_queue(runner)
    sl = repo.find_slice(spec["id"])
    assert sl["status"] == "failed" and "exit -50" in sl["error"]
    assert repo.get_upload(up["id"])["status"] == "slice_failed"
    assert repo.tasks(kind="slice")[0]["status"] == "done"  # deterministic failure: not retried


def test_slicer_reports_zero_grams_is_an_error(slicer, monkeypatch, tmp_path):
    """KNOWN_BUGS KB-4: a 'successful' slice with 0 g must fail, never become a free quote."""
    fake = {"error_string": "Success.", "return_code": 0,
            "sliced_plates": [{"filaments": [{"total_used_g": 0.0}], "total_predication": 627.0}]}
    monkeypatch.setattr(slicer, "_exec", lambda cmd, run_dir: (0, fake, 1.0))
    monkeypatch.setattr(slicer, "_profiles", lambda job: (tmp_path / "m", tmp_path / "p", tmp_path / "f"))
    job = SliceJob(model=CORPUS / "good_cube_20mm.stl", machine="m", process="p", filament="f")
    with pytest.raises(SliceError, match=r"reported 0(.0)? g"):
        slicer.slice(job)


def test_slicer_crash_is_retryable(slicer, monkeypatch, tmp_path):
    monkeypatch.setattr(slicer, "_exec", lambda cmd, run_dir: (-1073741819, None, 6.0))  # 0xC0000005
    monkeypatch.setattr(slicer, "_profiles", lambda job: (tmp_path / "m", tmp_path / "p", tmp_path / "f"))
    job = SliceJob(model=CORPUS / "good_cube_20mm.stl", machine="m", process="p", filament="f")
    with pytest.raises(SliceError) as e:
        slicer.slice(job)
    assert e.value.retryable and "crashed" in str(e.value)


# ------------------------------------------------------------------ loop behaviour

def test_runner_retries_then_fails(env):
    repo, ctx, runner = env
    up = repo.add_upload(CORPUS / "good_cube_20mm.stl")
    repo.enqueue_task("filter", up["id"])
    (repo.storage / "uploads" / up["storage_path"]).unlink()  # download will fail every time
    run_queue(runner)
    t = repo.tasks(kind="filter")[0]
    assert t["status"] == "failed" and t["attempts"] == 3 and "FileNotFoundError" in t["last_error"]
    assert runner.failed == 3


def test_runner_permanent_error_fails_immediately(env):
    repo, ctx, runner = env
    up = repo.add_upload(CORPUS / "good_cube_20mm.stl", status="ready_to_slice")
    repo.enqueue_task("slice", up["id"], None)  # slice task without a spec can never work
    run_queue(runner)
    t = repo.tasks(kind="slice")[0]
    assert t["status"] == "failed" and t["attempts"] == 1 and t["last_error"].startswith("permanent:")


def test_heartbeat_row(env):
    repo, ctx, runner = env
    runner.beat()
    hb = repo.t["worker_heartbeats"]["test-worker"]
    assert hb["slicer_version"] == "2.9.2.62" and hb["status"]["state"] == "idle"


def test_unknown_task_kind_is_permanent(env):
    repo, ctx, runner = env
    up = repo.add_upload(CORPUS / "good_cube_20mm.stl")
    repo.enqueue_task("filter", up["id"])
    repo.tasks()[0]["kind"] = "teleport"
    run_queue(runner)
    assert repo.tasks()[0]["status"] == "failed"


# ------------------------------------------------------------------ materials catalog (verify + cheapest Economy)

def _verify_task(repo, material_id):
    return repo._put("worker_tasks", {"kind": "verify_material", "upload_id": None, "spec_selection_id": None,
                                      "material_id": material_id, "priority": 0, "status": "pending",
                                      "attempts": 0, "max_attempts": 3})


@needs_bambu
def test_verify_material_success_and_failure(env):
    repo, ctx, runner = env
    good = repo.add_material("Bambu PETG HF @BBL X2D 0.4 nozzle", "Blue", 2.5)
    bad = repo.add_material("No Such Filament @BBL X2D 0.4 nozzle", "Ghost", 1.0)
    _verify_task(repo, good["id"])
    _verify_task(repo, bad["id"])
    run_queue(runner)
    g, b = repo.material(good["id"]), repo.material(bad["id"])
    assert g["verified_at"] and g["verify_error"] is None
    assert b["verified_at"] is None and "No Such Filament" in b["verify_error"]
    assert all(t["status"] == "done" for t in repo.tasks(kind="verify_material"))


def test_unverified_or_retired_materials_are_not_offered(env):
    repo, ctx, runner = env
    repo.add_material("Bambu PLA Matte @BBL X2D 0.4 nozzle", "Cheap but unverified", 0.5)
    cheap = repo.add_material("Bambu PLA Matte @BBL X2D 0.4 nozzle", "Cheap but retired", 0.4,
                              verified_at="2026-12-03T00:00:00Z", retired=True)
    names = [m["color_name"] for m in repo.materials_in_stock()]
    assert "Cheap but unverified" not in names and cheap["color_name"] not in names


def test_economy_uses_cheapest_offered_material(env):
    repo, ctx, runner = env
    cheapest = repo.add_material("Bambu PLA Matte @BBL X2D 0.4 nozzle", "Budget Gray", 1.5,
                                 verified_at="2026-12-03T00:00:00Z")
    up = repo.add_upload(CORPUS / "good_cube_20mm.stl")
    repo.enqueue_task("filter", up["id"])
    run_queue(runner, limit=1)
    spec = next(iter(repo.t["spec_selections"].values()))
    assert spec["material_id"] == cheapest["id"]


def test_economy_material_choice_and_fallback():
    offered = [{"id": "cheap"}, {"id": "black"}, {"id": "blue"}]  # cheapest first, as materials_in_stock()
    assert specs.economy_material(offered, {})["id"] == "cheap"
    assert specs.economy_material(offered, {specs.ECONOMY_MATERIAL_KEY: ""})["id"] == "cheap"
    assert specs.economy_material(offered, {specs.ECONOMY_MATERIAL_KEY: "black"})["id"] == "black"
    # Chosen material out of stock / retired (not in the offered list) -> cheapest
    assert specs.economy_material(offered, {specs.ECONOMY_MATERIAL_KEY: "gone"})["id"] == "cheap"
    assert specs.economy_material([], {specs.ECONOMY_MATERIAL_KEY: "black"}) is None


def test_economy_uses_owner_chosen_material(env):
    repo, ctx, runner = env
    repo.add_material("Bambu PLA Matte @BBL X2D 0.4 nozzle", "Budget Gray", 1.5, verified_at="2026-12-03T00:00:00Z")
    chosen = repo.add_material("Bambu PLA Basic @BBL X2D 0.4 nozzle", "Black", 1.8, verified_at="2026-12-03T00:00:00Z")
    repo.config[specs.ECONOMY_MATERIAL_KEY] = chosen["id"]
    up = repo.add_upload(CORPUS / "good_cube_20mm.stl")
    repo.enqueue_task("filter", up["id"])
    run_queue(runner, limit=1)
    spec = next(iter(repo.t["spec_selections"].values()))
    assert spec["material_id"] == chosen["id"]


def test_economy_falls_back_when_chosen_material_is_out_of_stock(env):
    repo, ctx, runner = env
    cheapest = repo.add_material("Bambu PLA Matte @BBL X2D 0.4 nozzle", "Budget Gray", 1.5,
                                 verified_at="2026-12-03T00:00:00Z")
    chosen = repo.add_material("Bambu PLA Basic @BBL X2D 0.4 nozzle", "Black", 1.8,
                               verified_at="2026-12-03T00:00:00Z", in_stock=False)
    repo.config[specs.ECONOMY_MATERIAL_KEY] = chosen["id"]
    up = repo.add_upload(CORPUS / "good_cube_20mm.stl")
    repo.enqueue_task("filter", up["id"])
    run_queue(runner, limit=1)
    spec = next(iter(repo.t["spec_selections"].values()))
    assert spec["material_id"] == cheapest["id"]


def test_publish_filament_profiles(env):
    from updworker.handlers import publish_filament_profiles
    repo, ctx, runner = env
    n = publish_filament_profiles(repo, ctx.slicer, "2.9.2.62")
    names = set(repo.t["filament_profiles_available"])
    assert n >= 50 and "Bambu PLA Basic @BBL X2D 0.4 nozzle" in names

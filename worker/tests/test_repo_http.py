"""SupabaseRepo request shapes, checked offline with httpx.MockTransport."""
from __future__ import annotations

import json

import httpx
import pytest

from updworker.repo import RepoError, SupabaseRepo


def make(handler, key="sb_secret_test"):
    repo = SupabaseRepo("https://example.supabase.co", key)
    repo.http = httpx.Client(base_url=repo.url, headers=repo.http.headers, transport=httpx.MockTransport(handler))
    return repo


def test_new_secret_keys_only_go_in_apikey_header():
    seen = {}

    def h(req):
        seen.update(req.headers)
        return httpx.Response(200, json=[])
    make(h).claim_task("w1")
    assert seen["apikey"] == "sb_secret_test" and "authorization" not in seen


def test_legacy_jwt_key_also_sent_as_bearer():
    seen = {}

    def h(req):
        seen.update(req.headers)
        return httpx.Response(200, json=[])
    make(h, key="eyJhbGciOi.legacy.jwt").claim_task("w1")
    assert seen["authorization"] == "Bearer eyJhbGciOi.legacy.jwt"


def test_claim_and_finish_use_rpc():
    calls = []

    def h(req):
        calls.append((req.method, req.url.path, json.loads(req.content or b"null")))
        if req.url.path.endswith("claim_worker_task"):
            return httpx.Response(200, json=[{"id": "t1", "kind": "filter"}])
        return httpx.Response(200, json={"id": "t1", "status": "done"})
    repo = make(h)
    assert repo.claim_task("w1") == {"id": "t1", "kind": "filter"}
    repo.finish_task("t1", "w1", False, "boom")
    assert calls[0] == ("POST", "/rest/v1/rpc/claim_worker_task", {"p_worker_id": "w1"})
    assert calls[1] == ("POST", "/rest/v1/rpc/finish_worker_task",
                        {"p_task_id": "t1", "p_worker_id": "w1", "p_ok": False, "p_error": "boom"})


def test_enqueue_skips_duplicates_and_inserts_otherwise():
    state = {"existing": [{"id": "t0"}], "posts": []}

    def h(req):
        if req.method == "GET":
            assert req.url.params["status"] == "in.(pending,claimed)"
            assert req.url.params["spec_selection_id"] == "eq.s1"
            return httpx.Response(200, json=state["existing"])
        state["posts"].append(json.loads(req.content))
        return httpx.Response(201)
    repo = make(h)
    repo.enqueue_task("slice", "u1", "s1")
    assert state["posts"] == []
    state["existing"] = []
    repo.enqueue_task("slice", "u1", "s1", priority=5)
    assert state["posts"] == [{"kind": "slice", "upload_id": "u1", "spec_selection_id": "s1", "priority": 5}]


def test_filter_task_without_spec_matches_null():
    def h(req):
        assert req.url.params["spec_selection_id"] == "is.null"
        return httpx.Response(200, json=[{"id": "t0"}])
    make(h).enqueue_task("filter", "u1")


def test_find_slice_by_key_filters_json_field():
    def h(req):
        assert req.url.params["settings_used->>slice_key"] == "eq.abc"
        assert req.url.params["status"] == "eq.succeeded"
        return httpx.Response(200, json=[{"id": "s1"}])
    assert make(h).find_slice_by_key("abc") == {"id": "s1"}


def test_fail_task_only_touches_own_claim():
    def h(req):
        assert req.method == "PATCH" and req.url.params["claimed_by"] == "eq.w1"
        assert req.url.params["status"] == "eq.claimed"
        body = json.loads(req.content)
        assert body["status"] == "failed" and body["finished_at"].endswith("+00:00")
        return httpx.Response(204)
    make(h).fail_task("t1", "w1", "nope")


def test_http_errors_become_repo_errors_without_the_key():
    def h(req):
        return httpx.Response(401, json={"message": "Invalid API key"})
    with pytest.raises(RepoError) as e:
        make(h).config_rows()
    assert "401" in str(e.value) and "sb_secret_test" not in str(e.value)


def test_network_errors_become_repo_errors():
    def h(req):
        raise httpx.ConnectError("no route")
    with pytest.raises(RepoError):
        make(h).claim_task("w1")


def test_download_streams_to_file(tmp_path):
    def h(req):
        assert req.url.path == "/storage/v1/object/uploads/c1/u1/original.stl"
        return httpx.Response(200, content=b"solid x")
    dest = tmp_path / "a" / "b.stl"
    make(h).download("uploads", "c1/u1/original.stl", dest)
    assert dest.read_bytes() == b"solid x"


def test_upload_upserts(tmp_path):
    src = tmp_path / "x.3mf"
    src.write_bytes(b"PK..")

    def h(req):
        assert req.method == "POST" and req.headers["x-upsert"] == "true"
        assert req.url.path == "/storage/v1/object/sliced/u1/s1.3mf" and req.content == b"PK.."
        return httpx.Response(200, json={"Key": "sliced/u1/s1.3mf"})
    make(h).upload_file("sliced", "u1/s1.3mf", src, "application/octet-stream")


def test_both_repos_implement_every_repo_method():
    """Guards against a method landing only in the Protocol or only in one implementation."""
    from memory_repo import MemoryRepo
    from updworker.repo import Repo
    wanted = [n for n in vars(Repo) if not n.startswith("_") and callable(vars(Repo)[n])]
    for cls in (SupabaseRepo, MemoryRepo):
        missing = [n for n in wanted if not callable(getattr(cls, n, None))]
        assert not missing, f"{cls.__name__} lacks {missing}"


def test_materials_in_stock_query_filters_and_sorts_cheapest_first():
    def h(req):
        p = req.url.params
        assert p["in_stock"] == "eq.true" and p["retired"] == "eq.false" and p["verified_at"] == "not.is.null"
        assert p["order"] == "cost_per_g_cents.asc,display_order.asc"
        return httpx.Response(200, json=[])
    make(h).materials_in_stock()


def test_replace_filament_profiles_upserts_then_drops_stale():
    calls = []

    def h(req):
        calls.append((req.method, req.url.params.get("on_conflict") or req.url.params.get("id")))
        if req.method == "GET":
            return httpx.Response(200, json=[{"id": "p1", "name": "Keep"}, {"id": "p2", "name": "Gone"}])
        return httpx.Response(201)
    n = make(h).replace_filament_profiles("X2D", [{"printer_model": "X2D", "name": "Keep"}])
    assert n == 1
    assert calls == [("POST", "printer_model,slicer,name"), ("GET", None), ("DELETE", "eq.p2")]

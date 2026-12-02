"""End-to-end check against the real Supabase project (needs worker/.env with the service role key).

    python worker/tests/e2e_supabase.py [model.stl] [--keep]

Creates a throwaway auth user (-> customer row), uploads the model to the `uploads` bucket, inserts an
`uploads` row and a filter task, runs the real worker until the queue is empty, checks the filter and
slice results and the sliced file, then deletes everything it created (unless --keep).
Not collected by pytest (it touches the live project).
"""
from __future__ import annotations

import argparse
import sys
import time
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from updworker.__main__ import exe_version  # noqa: E402
from updworker.bambu import BambuSlicer  # noqa: E402
from updworker.handlers import Context  # noqa: E402
from updworker.loop import Runner  # noqa: E402
from updworker.repo import SupabaseRepo  # noqa: E402
from updworker.settings import Settings  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("model", nargs="?", default=str(HERE / "corpus" / "good_cube_20mm.stl"))
    ap.add_argument("--keep", action="store_true", help="leave the test data in place")
    ap.add_argument("--external", action="store_true",
                    help="don't run a worker here: wait for the background worker to do the job")
    ap.add_argument("--wait", type=int, default=300, help="seconds to wait in --external mode")
    args = ap.parse_args()
    s = Settings.from_env()
    if s.problems():
        print("\n".join(s.problems()))
        return 1
    repo = SupabaseRepo(s.supabase_url, s.service_role_key)
    http = repo.http
    model = Path(args.model)
    ok = True

    def check(label: str, cond: bool, detail="") -> None:
        nonlocal ok
        ok &= bool(cond)
        print(f"{'PASS' if cond else 'FAIL'}  {label} {detail}")

    # 1. throwaway user -> customers row (trigger)
    email = f"e2e-{uuid.uuid4().hex[:10]}@example.com"
    r = http.post("/auth/v1/admin/users", json={"email": email, "email_confirm": True})
    r.raise_for_status()
    user_id = r.json()["id"]
    customer = http.get("/rest/v1/customers", params={"auth_user_id": f"eq.{user_id}"}).json()
    check("auth user created a customer row", len(customer) == 1)
    customer_id = customer[0]["id"]
    upload_id = str(uuid.uuid4())
    path = f"{customer_id}/{upload_id}/original{model.suffix.lower()}"
    try:
        # 2. upload + task
        repo.upload_file("uploads", path, model, "application/octet-stream")
        http.post("/rest/v1/uploads", json={
            "id": upload_id, "customer_id": customer_id, "storage_path": path, "original_filename": model.name,
            "file_type": model.suffix.lower().lstrip("."), "size_bytes": model.stat().st_size},
            headers={"Prefer": "return=minimal"}).raise_for_status()
        repo.enqueue_task("filter", upload_id)

        # 3. run the real worker until the queue is empty (or wait for the background worker)
        if args.external:
            deadline = time.time() + args.wait
            while time.time() < deadline:
                if repo.get_upload(upload_id)["status"] in ("sliced", "slice_failed", "rejected"):
                    tasks = http.get("/rest/v1/worker_tasks", params={"upload_id": f"eq.{upload_id}"}).json()
                    if all(t["status"] in ("done", "failed") for t in tasks):
                        break
                time.sleep(2)
            print(f"background worker finished in {args.wait - (deadline - time.time()):.0f}s")
        else:
            slicer = BambuSlicer(s.bambu_exe, s.bambu_profiles, s.work_dir, s.slice_timeout_s, s.keep_runs)
            runner = Runner(s, repo, Context(repo=repo, slicer=slicer, work_dir=s.work_dir), exe_version(s.bambu_exe))
            runner.beat()
            while runner.run_one():
                pass

        # 4. verify
        up = repo.get_upload(upload_id)
        check("upload sliced", up["status"] == "sliced", up["status"])
        fr = repo.latest_filter_result(upload_id)
        check("filter result stored", fr is not None, fr and fr["outcome"])
        sl = http.get("/rest/v1/slice_results", params={"upload_id": f"eq.{upload_id}"}).json()
        check("one successful slice", len(sl) == 1 and sl[0]["status"] == "succeeded",
              sl and f"{sl[0]['grams_total']} g, {sl[0]['print_time_s']} s, max {sl[0]['max_per_plate']}/plate")
        if sl and sl[0].get("sliced_3mf_path"):
            r = http.get(f"/storage/v1/object/sliced/{sl[0]['sliced_3mf_path']}")
            check("sliced 3MF in storage", r.status_code == 200 and r.content[:2] == b"PK", f"{len(r.content)} bytes")
        tasks = http.get("/rest/v1/worker_tasks", params={"upload_id": f"eq.{upload_id}"}).json()
        check("all tasks done", tasks and all(t["status"] == "done" for t in tasks), [t["status"] for t in tasks])
        online = http.post("/rest/v1/rpc/worker_online", json={}).json()
        check("worker_online() is true", online is True)
    finally:
        if args.keep:
            print(f"kept test data: upload {upload_id}, user {email}")
        else:
            sliced = http.get("/rest/v1/slice_results", params={"upload_id": f"eq.{upload_id}",
                                                                 "select": "sliced_3mf_path"}).json()
            for bucket, prefixes in (("uploads", [path]),
                                     ("sliced", [x["sliced_3mf_path"] for x in sliced if x.get("sliced_3mf_path")])):
                if prefixes:
                    http.request("DELETE", f"/storage/v1/object/{bucket}", json={"prefixes": prefixes})
            http.delete("/rest/v1/uploads", params={"id": f"eq.{upload_id}"})  # cascades to specs/results/tasks
            http.delete("/rest/v1/customers", params={"id": f"eq.{customer_id}"})
            http.delete(f"/auth/v1/admin/users/{user_id}")
            print("cleaned up test data")
    print("E2E OK" if ok else "E2E FAILED")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

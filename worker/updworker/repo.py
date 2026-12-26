"""Data access for the worker. Handlers only use the Repo methods below; SupabaseRepo implements
them over Supabase's REST (PostgREST) and Storage APIs with the service role key. The test suite
uses an in-memory implementation with the same methods."""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Protocol
from urllib.parse import quote

import httpx


class RepoError(Exception):
    """A database or storage call failed (network or HTTP error). Retryable."""


class Repo(Protocol):
    def claim_task(self, worker_id: str) -> dict | None: ...
    def finish_task(self, task_id: str, worker_id: str, ok: bool, error: str | None = None) -> dict: ...
    def fail_task(self, task_id: str, worker_id: str, error: str) -> None: ...
    def heartbeat(self, row: dict) -> None: ...
    def get_upload(self, upload_id: str) -> dict: ...
    def update_upload(self, upload_id: str, fields: dict) -> None: ...
    def config_rows(self) -> dict: ...
    def materials_in_stock(self) -> list[dict]: ...
    def material(self, material_id: str) -> dict: ...
    def update_material(self, material_id: str, fields: dict) -> None: ...
    def replace_filament_profiles(self, printer_model: str, rows: list[dict]) -> int: ...
    def slicer_profiles(self, printer_model: str) -> list[dict]: ...
    def latest_filter_result(self, upload_id: str) -> dict | None: ...
    def insert_filter_result(self, row: dict, findings: list[dict]) -> str: ...
    def get_spec(self, spec_id: str) -> dict: ...
    def find_spec(self, upload_id: str, spec_hash: str) -> dict | None: ...
    def insert_spec(self, row: dict) -> dict: ...
    def enqueue_task(self, kind: str, upload_id: str, spec_id: str | None = None, priority: int = 0) -> None: ...
    def find_slice(self, spec_id: str) -> dict | None: ...
    def find_slice_by_key(self, key: str) -> dict | None: ...
    def insert_slice_result(self, row: dict) -> dict: ...
    def update_slice_result(self, slice_id: str, fields: dict) -> None: ...
    def download(self, bucket: str, path: str, dest: Path) -> None: ...
    def upload_file(self, bucket: str, path: str, src: Path, content_type: str) -> None: ...


class SupabaseRepo:
    def __init__(self, url: str, key: str, timeout: float = 60.0):
        headers = {"apikey": key}
        if not key.startswith("sb_"):  # legacy JWT keys also go in Authorization; new sb_secret_ keys don't
            headers["Authorization"] = f"Bearer {key}"
        self.url = url.rstrip("/")
        self.http = httpx.Client(base_url=self.url, headers=headers, timeout=timeout)

    # ---------------------------------------------------------------- low level
    def _req(self, method: str, path: str, **kw) -> httpx.Response:
        try:
            r = self.http.request(method, path, **kw)
        except httpx.HTTPError as e:
            raise RepoError(f"{method} {path}: {type(e).__name__}: {e}") from e
        if r.status_code >= 400:
            raise RepoError(f"{method} {path}: HTTP {r.status_code}: {r.text[:500]}")
        return r

    def _select(self, table: str, params: dict) -> list[dict]:
        return self._req("GET", f"/rest/v1/{table}", params=params).json()

    def _one(self, table: str, params: dict) -> dict | None:
        rows = self._select(table, {**params, "limit": 1})
        return rows[0] if rows else None

    def _insert(self, table: str, rows, returning: bool = True):
        r = self._req("POST", f"/rest/v1/{table}", json=rows,
                      headers={"Prefer": "return=representation" if returning else "return=minimal"})
        return r.json() if returning else None

    def _update(self, table: str, match: dict, fields: dict) -> None:
        self._req("PATCH", f"/rest/v1/{table}", params={k: f"eq.{v}" for k, v in match.items()}, json=fields,
                  headers={"Prefer": "return=minimal"})

    def _rpc(self, fn: str, args: dict):
        return self._req("POST", f"/rest/v1/rpc/{fn}", json=args).json()

    # ---------------------------------------------------------------- tasks
    def claim_task(self, worker_id: str) -> dict | None:
        rows = self._rpc("claim_worker_task", {"p_worker_id": worker_id})
        return rows[0] if rows else None

    def finish_task(self, task_id: str, worker_id: str, ok: bool, error: str | None = None) -> dict:
        return self._rpc("finish_worker_task", {"p_task_id": task_id, "p_worker_id": worker_id, "p_ok": ok,
                                                "p_error": error})

    def fail_task(self, task_id: str, worker_id: str, error: str) -> None:
        """Mark a claimed task failed for good (no retries): it can never succeed."""
        self._req("PATCH", "/rest/v1/worker_tasks",
                  params={"id": f"eq.{task_id}", "claimed_by": f"eq.{worker_id}", "status": "eq.claimed"},
                  json={"status": "failed", "finished_at": datetime.now(timezone.utc).isoformat(), "last_error": error},
                  headers={"Prefer": "return=minimal"})

    def heartbeat(self, row: dict) -> None:
        self._req("POST", "/rest/v1/worker_heartbeats", json=row,
                  headers={"Prefer": "resolution=merge-duplicates,return=minimal"})

    def enqueue_task(self, kind: str, upload_id: str, spec_id: str | None = None, priority: int = 0) -> None:
        params = {"kind": f"eq.{kind}", "upload_id": f"eq.{upload_id}", "status": "in.(pending,claimed)"}
        params["spec_selection_id"] = f"eq.{spec_id}" if spec_id else "is.null"
        if self._one("worker_tasks", params):
            return  # already queued
        self._insert("worker_tasks", {"kind": kind, "upload_id": upload_id, "spec_selection_id": spec_id,
                                      "priority": priority}, returning=False)

    # ---------------------------------------------------------------- uploads, config, catalog
    def get_upload(self, upload_id: str) -> dict:
        row = self._one("uploads", {"id": f"eq.{upload_id}"})
        if row is None:
            raise LookupError(f"upload {upload_id} not found")
        return row

    def update_upload(self, upload_id: str, fields: dict) -> None:
        self._update("uploads", {"id": upload_id}, fields)

    def config_rows(self) -> dict:
        return {r["key"]: r["value"] for r in self._select("config", {"is_current": "eq.true", "select": "key,value"})}

    def materials_in_stock(self) -> list[dict]:
        """Offered materials, cheapest first (specs.economy_material() picks the Economy one)."""
        return self._select("materials", {"in_stock": "eq.true", "retired": "eq.false", "verified_at": "not.is.null",
                                          "order": "cost_per_g_cents.asc,display_order.asc"})

    def material(self, material_id: str) -> dict:
        row = self._one("materials", {"id": f"eq.{material_id}"})
        if row is None:
            raise LookupError(f"material {material_id} not found")
        return row

    def update_material(self, material_id: str, fields: dict) -> None:
        self._update("materials", {"id": material_id}, fields)

    def replace_filament_profiles(self, printer_model: str, rows: list[dict]) -> int:
        """Publish the filament profiles this worker can slice with (upsert, then drop vanished ones)."""
        if rows:
            self._req("POST", "/rest/v1/filament_profiles_available", params={"on_conflict": "printer_model,slicer,name"},
                      json=rows, headers={"Prefer": "resolution=merge-duplicates,return=minimal"})
        keep = {r["name"] for r in rows}
        have = self._select("filament_profiles_available", {"printer_model": f"eq.{printer_model}", "select": "id,name"})
        for r in have:
            if r["name"] not in keep:
                self._req("DELETE", "/rest/v1/filament_profiles_available", params={"id": f"eq.{r['id']}"})
        return len(rows)

    def slicer_profiles(self, printer_model: str) -> list[dict]:
        return self._select("slicer_profiles", {"printer_model": f"eq.{printer_model}", "active": "eq.true"})

    # ---------------------------------------------------------------- filter
    def latest_filter_result(self, upload_id: str) -> dict | None:
        return self._one("filter_results", {"upload_id": f"eq.{upload_id}", "order": "ran_at.desc"})

    def insert_filter_result(self, row: dict, findings: list[dict]) -> str:
        fr = self._insert("filter_results", row)[0]
        if findings:
            self._insert("filter_findings", [{**f, "filter_result_id": fr["id"]} for f in findings], returning=False)
        return fr["id"]

    # ---------------------------------------------------------------- specs and slices
    def get_spec(self, spec_id: str) -> dict:
        row = self._one("spec_selections", {"id": f"eq.{spec_id}"})
        if row is None:
            raise LookupError(f"spec {spec_id} not found")
        return row

    def find_spec(self, upload_id: str, spec_hash: str) -> dict | None:
        return self._one("spec_selections", {"upload_id": f"eq.{upload_id}", "spec_hash": f"eq.{spec_hash}"})

    def insert_spec(self, row: dict) -> dict:
        return self._insert("spec_selections", row)[0]

    def find_slice(self, spec_id: str) -> dict | None:
        return self._one("slice_results", {"spec_selection_id": f"eq.{spec_id}", "order": "created_at.desc"})

    def find_slice_by_key(self, key: str) -> dict | None:
        return self._one("slice_results", {"settings_used->>slice_key": f"eq.{key}", "status": "eq.succeeded",
                                           "order": "created_at.desc"})

    def insert_slice_result(self, row: dict) -> dict:
        return self._insert("slice_results", row)[0]

    def update_slice_result(self, slice_id: str, fields: dict) -> None:
        self._update("slice_results", {"id": slice_id}, fields)

    # ---------------------------------------------------------------- storage
    def download(self, bucket: str, path: str, dest: Path) -> None:
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            with self.http.stream("GET", f"/storage/v1/object/{bucket}/{quote(path)}") as r:
                if r.status_code >= 400:
                    raise RepoError(f"download {bucket}/{path}: HTTP {r.status_code}: {r.read()[:300]!r}")
                with open(dest, "wb") as f:
                    for chunk in r.iter_bytes():
                        f.write(chunk)
        except httpx.HTTPError as e:
            raise RepoError(f"download {bucket}/{path}: {e}") from e

    def upload_file(self, bucket: str, path: str, src: Path, content_type: str) -> None:
        with open(src, "rb") as f:
            self._req("POST", f"/storage/v1/object/{bucket}/{quote(path)}", content=f.read(),
                      headers={"Content-Type": content_type, "x-upsert": "true"})

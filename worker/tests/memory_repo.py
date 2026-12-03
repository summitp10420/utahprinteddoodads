"""In-memory Repo for tests: same methods as SupabaseRepo, data in dicts, storage in a folder.
Task claim/finish follow the SQL functions in supabase/migrations (priority, attempts, retries)."""
from __future__ import annotations

import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path

SEED_PROFILES = [
    ("machine", "Bambu Lab X2D 0.4 nozzle", None),
    ("process", "0.24mm Standard @BBL X2D", "economy"),
    ("process", "0.24mm Standard @BBL X2D", "draft_024"),
    ("process", "0.20mm Standard @BBL X2D", "standard_020"),
    ("process", "0.12mm High Quality @BBL X2D", "fine_012"),
    ("filament", "Bambu PLA Basic @BBL X2D 0.4 nozzle", None),
]


def _id() -> str:
    return str(uuid.uuid4())


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class MemoryRepo:
    def __init__(self, storage_dir: Path):
        self.storage = Path(storage_dir)
        self.t: dict[str, dict[str, dict]] = {n: {} for n in (
            "uploads", "config", "materials", "slicer_profiles", "filter_results", "filter_findings",
            "spec_selections", "slice_results", "worker_tasks", "worker_heartbeats")}
        self.calls: list[str] = []
        for kind, name, preset in SEED_PROFILES:
            self._put("slicer_profiles", {"printer_model": "X2D", "kind": kind, "name": name, "preset_key": preset,
                                          "overrides": {}, "active": True})
        fil = next(r for r in self.t["slicer_profiles"].values() if r["kind"] == "filament")
        for i, color in enumerate(("Black", "White"), 1):
            self._put("materials", {"type": "PLA", "brand_line": "Bambu PLA Basic", "color_name": color,
                                    "in_stock": True, "filament_profile_id": fil["id"], "display_order": i,
                                    "cost_per_g_cents": 2.0, "retired": False, "verified_at": _now()})
        self.config = {"filter.build_volume_mm": [256, 256, 261], "filter.max_file_mb": 100}

    # ---------------------------------------------------------------- helpers for tests
    def _put(self, table: str, row: dict) -> dict:
        row = {"id": _id(), "created_at": _now(), **row}
        self.t[table][row["id"]] = row
        return row

    def add_upload(self, src: Path, customer_id: str | None = None, **fields) -> dict:
        customer_id = customer_id or _id()
        uid = _id()
        ext = src.suffix.lower().lstrip(".")
        path = f"{customer_id}/{uid}/original.{ext}"
        dest = self.storage / "uploads" / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(src, dest)
        row = {"id": uid, "customer_id": customer_id, "storage_path": path, "original_filename": src.name,
               "file_type": ext, "size_bytes": src.stat().st_size, "scale_applied": 1, "status": "uploaded",
               "original_units_guess": None, **fields}
        self.t["uploads"][uid] = row
        return row

    def tasks(self, **match) -> list[dict]:
        return [t for t in self.t["worker_tasks"].values() if all(t.get(k) == v for k, v in match.items())]

    # ---------------------------------------------------------------- Repo methods
    def claim_task(self, worker_id: str) -> dict | None:
        self.calls.append("claim_task")
        cands = [t for t in self.t["worker_tasks"].values() if t["status"] == "pending" and t["attempts"] < t["max_attempts"]]
        if not cands:
            return None
        t = sorted(cands, key=lambda x: (-x["priority"], x["created_at"]))[0]
        t.update(status="claimed", claimed_by=worker_id, claimed_at=_now(), attempts=t["attempts"] + 1)
        return dict(t)

    def finish_task(self, task_id: str, worker_id: str, ok: bool, error: str | None = None) -> dict:
        t = self.t["worker_tasks"][task_id]
        assert t["status"] == "claimed" and t["claimed_by"] == worker_id
        if ok:
            t.update(status="done")
        elif t["attempts"] >= t["max_attempts"]:
            t.update(status="failed", last_error=error)
        else:
            t.update(status="pending", claimed_by=None, last_error=error)
        return dict(t)

    def fail_task(self, task_id: str, worker_id: str, error: str) -> None:
        t = self.t["worker_tasks"][task_id]
        assert t["claimed_by"] == worker_id
        t.update(status="failed", last_error=error)

    def heartbeat(self, row: dict) -> None:
        self.t["worker_heartbeats"][row["worker_id"]] = dict(row)

    def enqueue_task(self, kind: str, upload_id: str, spec_id: str | None = None, priority: int = 0) -> None:
        if any(t["kind"] == kind and t.get("upload_id") == upload_id and t.get("spec_selection_id") == spec_id
               and t["status"] in ("pending", "claimed") for t in self.t["worker_tasks"].values()):
            return
        self._put("worker_tasks", {"kind": kind, "upload_id": upload_id, "spec_selection_id": spec_id,
                                   "priority": priority, "status": "pending", "attempts": 0, "max_attempts": 3})

    def get_upload(self, upload_id: str) -> dict:
        return dict(self.t["uploads"][upload_id])

    def update_upload(self, upload_id: str, fields: dict) -> None:
        self.t["uploads"][upload_id].update(fields)

    def config_rows(self) -> dict:
        return dict(self.config)

    def materials_in_stock(self) -> list[dict]:
        offered = [dict(m) for m in self.t["materials"].values()
                   if m["in_stock"] and not m.get("retired") and m.get("verified_at")]
        return sorted(offered, key=lambda m: (float(m.get("cost_per_g_cents", 0)), m["display_order"]))

    def update_material(self, material_id: str, fields: dict) -> None:
        self.t["materials"][material_id].update(fields)

    def replace_filament_profiles(self, printer_model: str, rows: list[dict]) -> int:
        self.t.setdefault("filament_profiles_available", {})
        self.t["filament_profiles_available"] = {r["name"]: dict(r) for r in rows}
        return len(rows)

    def add_material(self, profile_name: str, color: str, cost: float, **fields) -> dict:
        prof = next((r for r in self.t["slicer_profiles"].values() if r["name"] == profile_name), None)
        if prof is None:
            prof = self._put("slicer_profiles", {"printer_model": "X2D", "kind": "filament", "name": profile_name,
                                                 "preset_key": None, "overrides": {}, "active": True})
        return self._put("materials", {"type": "X", "brand_line": profile_name.split(" @")[0], "color_name": color,
                                       "in_stock": True, "filament_profile_id": prof["id"], "display_order": 9,
                                       "cost_per_g_cents": cost, "retired": False, "verified_at": None, **fields})

    def material(self, material_id: str) -> dict:
        return dict(self.t["materials"][material_id])

    def slicer_profiles(self, printer_model: str) -> list[dict]:
        return [dict(r) for r in self.t["slicer_profiles"].values() if r["printer_model"] == printer_model and r["active"]]

    def latest_filter_result(self, upload_id: str) -> dict | None:
        rows = [r for r in self.t["filter_results"].values() if r["upload_id"] == upload_id]
        return dict(rows[-1]) if rows else None

    def insert_filter_result(self, row: dict, findings: list[dict]) -> str:
        fr = self._put("filter_results", row)
        for f in findings:
            self._put("filter_findings", {**f, "filter_result_id": fr["id"]})
        return fr["id"]

    def get_spec(self, spec_id: str) -> dict:
        return dict(self.t["spec_selections"][spec_id])

    def find_spec(self, upload_id: str, spec_hash: str) -> dict | None:
        return next((dict(s) for s in self.t["spec_selections"].values()
                     if s["upload_id"] == upload_id and s["spec_hash"] == spec_hash), None)

    def insert_spec(self, row: dict) -> dict:
        assert not self.find_spec(row["upload_id"], row["spec_hash"]), "unique (upload_id, spec_hash)"
        return dict(self._put("spec_selections", row))

    def find_slice(self, spec_id: str) -> dict | None:
        rows = [s for s in self.t["slice_results"].values() if s["spec_selection_id"] == spec_id]
        return dict(rows[-1]) if rows else None

    def find_slice_by_key(self, key: str) -> dict | None:
        rows = [s for s in self.t["slice_results"].values()
                if s["status"] == "succeeded" and (s.get("settings_used") or {}).get("slice_key") == key]
        return dict(rows[-1]) if rows else None

    def insert_slice_result(self, row: dict) -> dict:
        if row.get("status") == "succeeded":
            assert row.get("grams_total", 0) > 0 and row.get("print_time_s", 0) > 0  # DB check constraint
        return dict(self._put("slice_results", row))

    def update_slice_result(self, slice_id: str, fields: dict) -> None:
        row = self.t["slice_results"][slice_id]
        row.update(fields)
        if row["status"] == "succeeded":
            assert row.get("grams_total", 0) > 0 and row.get("print_time_s", 0) > 0

    def download(self, bucket: str, path: str, dest: Path) -> None:
        self.calls.append(f"download {bucket}/{path}")
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(self.storage / bucket / path, dest)

    def upload_file(self, bucket: str, path: str, src: Path, content_type: str) -> None:
        dest = self.storage / bucket / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(src, dest)

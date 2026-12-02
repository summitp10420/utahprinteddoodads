"""Main loop: heartbeat thread + claim/handle/finish, until stopped."""
from __future__ import annotations

import logging
import signal
import threading
import time
import traceback
from datetime import datetime, timezone

from .handlers import HANDLERS, Context, Permanent
from .repo import Repo, RepoError
from .settings import VERSION, Settings

log = logging.getLogger(__name__)


class Runner:
    def __init__(self, settings: Settings, repo: Repo, ctx: Context, slicer_version: str | None = None):
        self.s = settings
        self.repo = repo
        self.ctx = ctx
        self.slicer_version = slicer_version
        self.stop = threading.Event()
        self.current: dict | None = None
        self.processed = 0
        self.failed = 0

    # ---------------------------------------------------------------- heartbeat
    def beat(self) -> None:
        cur = self.current
        self.repo.heartbeat({
            "worker_id": self.s.worker_id, "hostname": self.s.hostname, "version": VERSION,
            "slicer_version": self.slicer_version, "last_seen_at": datetime.now(timezone.utc).isoformat(),
            "status": {"state": "busy" if cur else "idle", "task_id": cur and cur["id"],
                       "task_kind": cur and cur["kind"], "processed": self.processed, "failed": self.failed},
        })

    def _heartbeat_loop(self) -> None:
        while not self.stop.is_set():
            try:
                self.beat()
            except Exception as e:  # noqa: BLE001 - never let the heartbeat thread die
                log.warning("heartbeat failed: %s", e)
            self.stop.wait(self.s.heartbeat_interval_s)

    # ---------------------------------------------------------------- tasks
    def run_one(self) -> bool:
        """Claim and run one task. Returns False when the queue is empty."""
        task = self.repo.claim_task(self.s.worker_id)
        if not task:
            return False
        self.current = task
        t0 = time.perf_counter()
        log.info("task %s %s (attempt %s/%s)", task["kind"], task["id"], task["attempts"], task["max_attempts"])
        try:
            handler = HANDLERS.get(task["kind"])
            if handler is None:
                raise Permanent(f"unknown task kind {task['kind']}")
            handler(self.ctx, task)
        except Permanent as e:
            log.warning("task %s cannot succeed: %s", task["id"], e)
            self._finish(task, False, f"permanent: {e}", final=True)
        except Exception as e:  # noqa: BLE001 - recorded on the task and retried
            log.error("task %s failed: %s\n%s", task["id"], e, traceback.format_exc())
            self._finish(task, False, f"{type(e).__name__}: {e}"[:2000])
        else:
            self._finish(task, True)
            self.processed += 1
            log.info("task %s done in %.1fs", task["id"], time.perf_counter() - t0)
        finally:
            self.current = None
        return True

    def _finish(self, task: dict, ok: bool, error: str | None = None, final: bool = False) -> None:
        if not ok:
            self.failed += 1
        try:
            if final:
                self.repo.fail_task(task["id"], self.s.worker_id, error or "failed")
            else:
                self.repo.finish_task(task["id"], self.s.worker_id, ok, error)
        except RepoError as e:
            log.error("could not finish task %s: %s (the claim expires after 10 minutes)", task["id"], e)

    def run(self, once: bool = False) -> None:
        signal.signal(signal.SIGINT, lambda *_: self.stop.set())
        if hasattr(signal, "SIGBREAK"):
            signal.signal(signal.SIGBREAK, lambda *_: self.stop.set())  # Ctrl+Break / service stop on Windows
        hb = threading.Thread(target=self._heartbeat_loop, name="heartbeat", daemon=True)
        hb.start()
        log.info("worker %s started (v%s, slicer %s)", self.s.worker_id, VERSION, self.slicer_version)
        backoff = self.s.poll_interval_s
        while not self.stop.is_set():
            try:
                busy = self.run_one()
                backoff = self.s.poll_interval_s
            except RepoError as e:
                log.warning("database unreachable: %s", e)
                busy = False
                backoff = min(backoff * 2, 60)
            if once and not busy:
                break
            if not busy:
                self.stop.wait(backoff)
        self.stop.set()
        log.info("worker stopped (%d done, %d failed)", self.processed, self.failed)

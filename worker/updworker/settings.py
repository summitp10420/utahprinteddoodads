"""Worker settings from environment variables, optionally loaded from worker/.env."""
from __future__ import annotations

import os
import socket
from dataclasses import dataclass, field
from pathlib import Path

WORKER_DIR = Path(__file__).resolve().parents[1]
VERSION = "0.1.0"


def load_dotenv(path: Path) -> None:
    """Minimal .env reader: KEY=VALUE lines, # comments. Real env vars win."""
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key.strip(), value)


@dataclass
class Settings:
    supabase_url: str = ""
    service_role_key: str = field(default="", repr=False)  # never logged
    worker_id: str = "desktop-1"
    bambu_exe: Path = Path(r"C:\Program Files\Bambu Studio\bambu-studio.exe")
    bambu_profiles: Path = Path(r"C:\Program Files\Bambu Studio\resources\profiles\BBL")
    work_dir: Path = WORKER_DIR / "work"
    poll_interval_s: float = 2.0
    heartbeat_interval_s: float = 15.0
    slice_timeout_s: int = 600
    keep_runs: int = 50  # slice run folders kept for debugging
    hostname: str = field(default_factory=socket.gethostname)

    @classmethod
    def from_env(cls, env_file: Path | None = WORKER_DIR / ".env") -> "Settings":
        if env_file:
            load_dotenv(env_file)
        e = os.environ
        s = cls()
        s.supabase_url = e.get("SUPABASE_URL", "").rstrip("/")
        s.service_role_key = e.get("SUPABASE_SERVICE_ROLE_KEY", "")
        s.worker_id = e.get("WORKER_ID", s.worker_id)
        s.bambu_exe = Path(e.get("BAMBU_STUDIO_EXE", s.bambu_exe))
        s.bambu_profiles = Path(e.get("BAMBU_PROFILES_DIR", s.bambu_profiles))
        s.work_dir = Path(e.get("WORKER_WORK_DIR", s.work_dir))
        s.poll_interval_s = float(e.get("WORKER_POLL_INTERVAL_S", s.poll_interval_s))
        s.slice_timeout_s = int(e.get("WORKER_SLICE_TIMEOUT_S", s.slice_timeout_s))
        return s

    def problems(self) -> list[str]:
        out = []
        if not self.supabase_url:
            out.append("SUPABASE_URL is not set (worker/.env)")
        if not self.service_role_key or self.service_role_key == "replace-me":
            out.append("SUPABASE_SERVICE_ROLE_KEY is not set (worker/.env)")
        if not self.bambu_exe.exists():
            out.append(f"Bambu Studio not found at {self.bambu_exe}")
        if not self.bambu_profiles.is_dir():
            out.append(f"Bambu profiles not found at {self.bambu_profiles}")
        return out

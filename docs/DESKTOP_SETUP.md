# Desktop setup (Windows)

The desktop is both the dev machine and the slicing worker. Do these once.

## 1. Required now (Phase 0–1)

| Tool | Check | Install if missing |
|---|---|---|
| Git | `git --version` | https://git-scm.com/download/win |
| Python 3.11 or newer | `py -3 --version` | https://www.python.org/downloads/windows/ (tick "Add python.exe to PATH") |
| Bambu Studio 2.9.2.62 | installed | already installed |

Clone (skip if the folder already has the repo):
```powershell
git clone https://github.com/summitp10420/utahprinteddoodads C:\Users\parke\Projects\utahprinteddoodads
```

Python venv (from the repo root):
```powershell
cd C:\Users\parke\Projects\utahprinteddoodads
py -3 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r spike\requirements.txt
pip install -r worker\requirements.txt
```
If PowerShell blocks `Activate.ps1`, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once. Or call `.venv\Scripts\python.exe` directly.

Bambu Studio paths (the spike tools find these automatically; override with env vars if yours differ):
- `BAMBU_STUDIO_EXE`: default `C:\Program Files\Bambu Studio\bambu-studio.exe`
- `BAMBU_PROFILES_DIR`: default `C:\Program Files\Bambu Studio\resources\profiles\BBL`

## 2. Needed later

| Phase | Tool | Notes |
|---|---|---|
| 2 | Supabase CLI | `npm i -g supabase` or Scoop; needs Docker Desktop for a local stack (optional; can work against the cloud project) |
| 2 | Supabase account / project | Free tier; **ask the owner before creating** |
| 3 | NSSM or Task Scheduler | to run the worker as a background service; decided in Phase 3 |
| 4 | Node.js LTS (20+) | https://nodejs.org |
| 4 | Vercel account | Hobby; ask before linking |
| 5 | Stripe account (test mode) | Stripe Tax enabled with Utah registration in test mode |
| 5 | Gmail app password | Google Account → Security → 2-Step Verification → App passwords |

## 3. Power settings
For the worker (Phase 3+), set Windows to never sleep while plugged in, or the site will show "down for maintenance".

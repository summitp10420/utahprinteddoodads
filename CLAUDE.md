# CLAUDE.md — Utah Printed Doodads

Instant-quote 3D printing service for McBrier Tools LLC (Salt Lake City, UT). **Proof of concept**: one printer, one operator, free tiers, Stripe test mode.

## Read first, every session
1. `docs/STATUS.md`: which phase we're in, what's done, the exact next step.
2. `PLAN.md`: scope, architecture, pricing, filter rules, phases (approved by the owner).
3. `SCHEMA.md`: database design (approved by the owner).
4. `docs/DECISIONS.md`: every decision the owner has made so far, with reasons. Don't re-ask anything settled there.
5. `docs/DESKTOP_SETUP.md`: Windows machine prerequisites.
6. `docs/OPERATIONS.md`: the owner's manual (procedures + common commands).
7. `docs/KNOWN_BUGS.md`: known bugs and deferred fixes.

## Where this runs
- The owner's **Windows desktop** on the home LAN is both the dev machine and the slicing worker. Repo: `C:\Users\parke\Projects\utahprinteddoodads`.
- Bambu Studio **2.9.2.62** is installed. OrcaSlicer is the fallback and is **not installed**. Ask before installing it.
- Shell commands may run in PowerShell or Git Bash. Write scripts in Python so they run the same on both; avoid bash-only scripts for anything the worker uses.

## Working rules (from the owner)
- **Build one phase at a time and stop at the end of each phase** with a report: what was built, how it was tested, open issues, the next phase. Update `docs/STATUS.md` before stopping.
- **Keep `docs/OPERATIONS.md` current** (owner's request): whenever a phase adds something the owner runs, checks or changes (commands, procedures, troubleshooting), update it in the same phase. Check every command in it still works before stopping. Log new known bugs in `docs/KNOWN_BUGS.md`.
- **Ask before anything hard to reverse:** creating paid services or projects (Supabase, Vercel, Stripe, Shippo…), schema changes after Phase 2, anything touching money, installing system-wide software.
- **Tell the owner plainly when something they asked for is a bad idea.** They want pushback, not compliance.
- **Secrets** live only in `.env` files (gitignored). Commit `.env.example` with placeholder values. The Supabase **service role key** is only ever in `worker/.env` and server-side web env vars, never in browser code or `NEXT_PUBLIC_*` vars.
- Don't put the owner's personal email address or home address in committed files. They go in env vars or the `config`/`locations` tables at runtime.
- Never hardcode the site URL; use `NEXT_PUBLIC_SITE_URL`.
- Money is integer cents. Rates live in the `config`/`materials` tables, never in code.
- **Never modify customer geometry.** The only allowed transform is a unit rescale (×25.4 or ×0.001) that the customer explicitly accepts, recorded in `uploads.scale_applied`.
- Keep a clean seam for future printer control (`printers.control_adapter`); v1 printing is manual from Bambu Studio.

## Git
- Default branch `main`. Work each phase on a branch named `phase-N-short-name`. Push it, and at phase end ask the owner whether to open a PR or merge into `main`.
- Don't open PRs unless the owner asks.
- Commit messages: imperative summary line, then a short body.

## Layout
```
spike/      Phase 0: slicer CLI spike tools + FINDINGS.md
worker/     Phase 1/3: Python intake filter, slicer wrapper, poller, Windows service
supabase/   Phase 2: migrations, seed, RLS tests
web/        Phase 4+: Next.js app (Vercel)
docs/       STATUS, DECISIONS, DESKTOP_SETUP
```

## Tech
- Python 3.11+ (worker): trimesh, numpy, pymeshlab where needed, pytest. Use a venv at `.venv` in the repo root.
- Next.js on Vercel (Hobby during the POC), Supabase (Free during the POC), Stripe Checkout + Stripe Tax (test mode), Gmail SMTP with an app password for email.

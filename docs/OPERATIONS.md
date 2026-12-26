# Operations manual

How to run, check, update and fix Utah Printed Doodads. Kept up to date every phase.
All commands are **PowerShell** on the desktop. Most start with `cd $repo`:

```powershell
$repo = 'C:\Users\parke\Projects\utahprinteddoodads'
```

---

## 1. What runs where

| Piece | Where | Notes |
|---|---|---|
| **Worker** (checks files, slices, quotes) | This desktop, scheduled task `UtahPrintedDoodadsWorker` | Starts at Windows logon and restarts itself. Must be running or the site shows "down for maintenance". |
| **Bambu Studio 2.9.2.62** | This desktop | Used by the worker from the command line. You can still use the app normally. |
| **Database + file storage** | Supabase project `utahprinteddoodads` (`dbbpixuorkeilsnlrasx`) | Dashboard: https://supabase.com/dashboard/project/dbbpixuorkeilsnlrasx |
| **Website** | **https://utahprinteddoodads.vercel.app** (Vercel, team McBrier Tools, Hobby). Also runs locally with `npm run dev` | See §5. |
| **Code** | github.com/summitp10420/utahprinteddoodads, branch `main` | Local copy: `C:\Users\parke\Projects\utahprinteddoodads` |

Secrets live only in `worker\.env` (and `web\.env.local` from Phase 4). Both are gitignored. Never paste keys into chat, email or committed files.

---

## 2. Common commands

### Worker
| What | Command |
|---|---|
| Is it running? | `Get-ScheduledTask -TaskName UtahPrintedDoodadsWorker \| Select-Object TaskName, State` |
| Last 20 log lines | `Get-Content "$repo\worker\work\logs\worker.log" -Tail 20` |
| Follow the log live (Ctrl+C to stop) | `Get-Content "$repo\worker\work\logs\worker.log" -Tail 20 -Wait` |
| Stop (task **and** its Python process) | `powershell -ExecutionPolicy Bypass -File "$repo\worker\stop_worker.ps1"` |
| Start | `Start-ScheduledTask -TaskName UtahPrintedDoodadsWorker` |
| Restart (after an update or `.env` change) | `powershell -ExecutionPolicy Bypass -File "$repo\worker\restart_worker.ps1"` (expect `workers running: 1`) |
| Check setup (key, Bambu, database) | `cd "$repo\worker"; ..\.venv\Scripts\python.exe -m updworker check` |
| Run in this window instead of the background (stop the task first) | `cd "$repo\worker"; ..\.venv\Scripts\python.exe -m updworker run` |
| Install the background task | `powershell -ExecutionPolicy Bypass -File "$repo\worker\install_task.ps1"` |
| Remove the background task | `powershell -ExecutionPolicy Bypass -File "$repo\worker\install_task.ps1" -Uninstall` |

> **Note:** the worker loads its Python code and `.env` when it starts. After `git pull` or editing `worker\.env`, **restart** it with `restart_worker.ps1`.
> `Stop-ScheduledTask` on its own does **not** stop the worker (the Python process keeps running old code); use `stop_worker.ps1`.
> In Task Manager the worker shows as **two** `python.exe` processes (the venv launcher plus the real Python). That's one worker.

### Tests
| What | Command | Expect |
|---|---|---|
| All Python tests (filter, worker with real slices, spike) | `cd $repo; .venv\Scripts\python.exe -m pytest worker\tests spike\tests -q` | `104 passed` (~60 s) |
| Live end-to-end test (throwaway user + upload, cleans up) | `cd $repo; .venv\Scripts\python.exe worker\tests\e2e_supabase.py --external` | `E2E OK` |
| Database / security tests (offline) | `cd "$repo\supabase"; npm test` | `pass 27` |

`--external` lets the running background worker do the job. Without it the test runs its own worker, so stop the task first if you want a clean comparison.

### File checks and slicing by hand
| What | Command |
|---|---|
| Run the file check on any model | `cd "$repo\worker"; ..\.venv\Scripts\python.exe -m intake C:\path\to\part.stl` |
| Same, with every measurement | `... -m intake C:\path\to\part.stl --full` |
| Check a folder of real files (see §4.6) | `cd $repo; .venv\Scripts\python.exe worker\tests\run_realworld.py` |
| List the X2D profiles Bambu Studio has | `cd $repo; .venv\Scripts\python.exe spike\profiles.py --list` |

---

## 3. Daily / routine

1. **Is the site able to quote?** It is when the worker is running and has checked in within 60 s. Quick check: `Get-Content "$repo\worker\work\logs\worker.log" -Tail 5`. Recent lines, or a quiet log after "started", is fine.
2. **Keep the PC awake.** Settings → System → Power & battery → Screen and sleep → **Never** when plugged in. Sleeping means "down for maintenance".
3. **After a Windows restart:** the worker starts by itself when you log in. If you're not logged in, it isn't running.

---

## 4. Procedures

### 4.1 Update the code on this desktop
```powershell
cd $repo
git pull
.venv\Scripts\python.exe -m pip install -r worker\requirements.txt
cd web; npm install; cd ..
powershell -ExecutionPolicy Bypass -File worker\restart_worker.ps1
.venv\Scripts\python.exe worker\tests\e2e_supabase.py --external
```

### 4.2 Replace (rotate) the Supabase secret key
Do this if the key may have leaked, or once a year.
1. Supabase → Project Settings → **API Keys** → Secret keys → **Add new secret key** (name it `desktop-worker-YYYY`).
2. `notepad "$repo\worker\.env"`, replace the value of `SUPABASE_SERVICE_ROLE_KEY`, save.
3. Restart the worker (§2) and run `python -m updworker check`.
4. Once the website is deployed, update the key there too (§5).
5. Back in Supabase, **delete the old key**.

### 4.3 Change a price or setting
Settings are versioned: you never edit a value in place. Inserting a new row retires the old one, and existing quotes keep the rates they were made with. Until the admin screen exists (Phase 6), use the Supabase **SQL Editor**:
```sql
insert into config (key, value) values ('markup', '1.25');     -- numbers as JSON
insert into config (key, value, is_public) values ('order_minimum_cents', '1200', true);
select key, value, version from config where is_current order by key;   -- see current values
```
Keys and starting values are in PLAN.md §4. Money keys end in `_cents` (1200 = $12.00).

### 4.4 Put a material in or out of stock
```sql
update materials set in_stock = false where brand_line = 'Bambu PLA Basic' and color_name = 'White';
```

### 4.5 After updating Bambu Studio
Profile names can change between versions, and the worker needs the exact names.
1. Stop the worker.
2. `cd $repo; .venv\Scripts\python.exe spike\profiles.py --list`. Check the names match the `slicer_profiles` table (SQL: `select kind, name, preset_key from slicer_profiles;`).
3. Run the Python tests (§2). The worker tests slice for real.
4. Start the worker and run the live end-to-end test.
5. If names changed, ask Claude to add new `slicer_profiles` rows rather than editing by hand.

### 4.6 Tune the file checks with real files (KNOWN_BUGS KB-8)
1. Copy 10–20 real models into `$repo\worker\tests\realworld\` (gitignored).
2. Optional: add `expected.json` there, e.g. `{"bracket.stl": "pass", "broken.stl": "reject"}`.
3. Run `.venv\Scripts\python.exe worker\tests\run_realworld.py` and send Claude the summary.

### 4.7 Restore the FairPrice project
It was paused on 2026-12-02 to free a free-plan slot. Restoring it means pausing another project, or moving McBrier Tools to Pro. Supabase dashboard → FairPrice → Restore.

### 4.8 Set up email (Gmail) and Stripe (test mode)
Both go in `web\.env.local` (gitignored): `notepad "$repo\web\.env.local"`. On Vercel the same names go under Project → Settings → Environment Variables.

| Setting | Where to get it |
|---|---|
| `SMTP_USER`, `EMAIL_FROM`, `ADMIN_EMAIL` | your Gmail address (`ADMIN_EMAIL` gets the "new paid order" alerts) |
| `SMTP_PASSWORD` | Google Account → Security → 2-Step Verification → **App passwords** → create "doodads" → paste the 16 letters **without spaces**. Not your normal Gmail password. |
| `STRIPE_SECRET_KEY` | Stripe dashboard with **Test mode on** → Developers → API keys → Secret key (`sk_test_…`). The site refuses live keys. |
| `STRIPE_WEBHOOK_SECRET` | Claude sets this up when the webhook is registered (`whsec_…`). |
| `ORDER_LINK_SECRET` | already generated. Don't change it (old order links would stop working). |

After editing, restart the site (Ctrl+C, then `npm run dev`). Test card for checkout: **4242 4242 4242 4242**, any future date, any CVC.

To get real sales tax numbers in test mode: Stripe → Tax → Registrations → add **Utah**. Without it, checkout charges $0 tax and the order is flagged `tax_not_calculated`.

### 4.9 Pickup address
Stored in the database (`locations.address`), never in code. It's currently a **test address** (100 Test Street, Salt Lake City, UT 84103). Before live sales, ask Claude to set the real one, or run in the SQL Editor:
```sql
update locations set address = '{"line1": "...", "city": "Salt Lake City", "state": "UT", "postal_code": "841..", "country": "US"}'::jsonb where name = 'Home shop';
```

---

## 5. Website

Live at **https://utahprinteddoodads.vercel.app** (test mode: no real orders). Vercel dashboard: https://vercel.com/mcbtools/utahprinteddoodads

### How it gets updated (Vercel)
- **Automatic:** every push to `main` on GitHub deploys to production. Pushes to other branches make a *preview* deployment with its own URL (see the Vercel dashboard → Deployments).
- **Manual** (deploy exactly what's on this PC; uploads only `web/`):
  ```powershell
  cd $repo; npx vercel deploy --prod --yes --scope mcbtools
  ```
- **Settings/secrets:** Vercel dashboard → Settings → Environment Variables. Secrets are stored as *sensitive* (write-only). After changing one, **redeploy** (Deployments → ⋯ → Redeploy) for it to take effect.
- **Live test** (throwaway users, cleans up): `cd "$repo\web"; node --env-file=.env.local scripts/e2e.mjs --base https://utahprinteddoodads.vercel.app` (expect `WEB E2E OK`).
- Turn on **two-factor authentication** for the Vercel account: https://vercel.com/account/settings/authentication

### Running it locally

### Commands
| What | Command |
|---|---|
| Start the site (keep the window open; Ctrl+C stops it) | `cd "$repo\web"; npm run dev` then open http://localhost:3000 |
| Website unit tests | `cd "$repo\web"; npm test` (expect `16 passed`) |
| Website end-to-end test (site must be running in another window) | `cd "$repo\web"; npm run e2e` (expect `WEB E2E OK`, ~2 min) |
| Production build check | `cd "$repo\web"; npm run build` |
| Install/refresh packages after `git pull` | `cd "$repo\web"; npm install` |

`npm run e2e` uses throwaway test logins, uploads four sample models through the real site, worker and database, checks the quotes, warnings, units question and customer isolation, then deletes everything it made.

### Settings file
`web\.env.local` (gitignored; template `web\.env.example`) holds the Supabase URL, the publishable key (safe for browsers) and `SUPABASE_SECRET_KEY`, the same secret key as `worker\.env`. When you rotate the key (§4.2), update both files and restart the site.

### Try it yourself
1. Start the site (above) and open http://localhost:3000.
2. Drop an STL/3MF/OBJ on the page: you see a 3D preview and its size right away.
3. Click **Upload and get a quote**. The page shows "Checking your file…", then the quote in about 15–60 s.
4. Change settings (layer height, infill, supports, quantity): the quote recalculates.
5. Checkout is not built yet (Phase 5).

Needs **anonymous sign-ins enabled** in Supabase (on since 2026-12-02). If it's ever turned off, uploads fail with "We couldn't start your session".

> Quotes open only in the browser that created them. After checkout, the order opens anywhere from the link in the confirmation email.

---

## 5b. Orders: the admin screen

**Sign in:** https://utahprinteddoodads.vercel.app/admin → enter your admin email → click the link in the email (works once, for 1 hour). No password. The link is sent through the site's Gmail, so if email is broken you can't sign in (ask Claude for a link). Sign out at the top right.

**How an order flows:** customer pays → order arrives as **Needs review** (you also get the "New paid order" email). Nothing prints by itself.

| Tab / status | What you do (buttons on the order page) |
|---|---|
| **Needs review** | Check the file, settings and any accepted warnings → **Approve**, **Put on hold** (with a reason; back with "Back to review"), or **Refuse + refund** (with a reason; refunds in full through Stripe and emails the customer) |
| **Approved · print it** | **Download sliced 3MF**, open it in Bambu Studio, print (copy the object for quantity > 1) → **Start printing** (records print attempt #1) |
| **Printing** | **Printed OK** (optionally enter the actual grams from Bambu) or **Print failed**: pick the cause (printer / material / operator = our cost; file = the customer's) and a reason |
| **Failed print** | **Reprint**: back to approved; the next "Start printing" records attempt #2 |
| **Printed · mark ready** | **Ready for pickup**: emails the customer the pickup address plus your note (e.g. "side door, after 5 pm") |
| **Ready for pickup** | **Picked up / completed** |

Every step is recorded in the order's history with your name, and notes are kept with the order. The order page also links the payment in Stripe.

**Materials** (admin → Materials):
- The list customers choose from. Each row shows status (**In stock**, **Out of stock**, **Verifying…**, **Failed test slice** with Bambu's reason) and cost per gram. The **Economy** badge marks the material new quotes start with: the one you chose in Prices & settings, or the cheapest offered if you haven't chosen (or yours is out of stock).
- **Add a material or color:** pick the Bambu filament profile (the dropdown lists the ones your X2D supports, as reported by the desktop worker), name the color, pick a swatch, and enter your cost per gram ($ per kg ÷ 10; Bambu's list price is suggested). Flags (abrasive, needs drying, works in AMS) are pre-filled from the type. The worker then **test-slices a 20 mm cube** with that profile on your build plate. The material appears to customers only if that works (usually under a minute).
- **Out of stock** hides it temporarily. **Retire** hides it for good but keeps it for past orders (materials are never deleted). Restore from "Show retired materials".
- **Failed test slice** usually means the filament isn't allowed on the build plate set in Prices & settings (e.g. PETG/ABS on the Cool Plate). Change the plate or don't offer that filament, then **Retry test**.
- Pricier filament automatically costs more: material price = grams × its cost per gram × (1 + waste) × markup.

**Prices & settings** (admin → Prices & settings):
- Edit markup, handling fee, order minimum, machine-rate inputs, quote validity, upload limits and file-check thresholds. Each save is a **new version**: existing quotes keep their prices. Values have sanity ranges (e.g. markup 1–5) to catch typos. The **price preview** shows sample parts with the values in the boxes *before* you save.
- **Economy material:** the material every new upload is first quoted in (customers can switch). **Automatic** = the cheapest offered material. If the material you pick goes out of stock or is retired, quotes fall back to the cheapest until it's back; the page says so. Takes effect for new uploads only after the desktop worker is updated (§4.1).
- **Build plate:** the plate quotes are sliced for (default Textured PEI). Set it to the plate you actually print on: Bambu refuses some filaments on some plates.
- **Pickup address:** used for sales tax and the pickup email. It's still the **test address**: put the real one in before live sales.

**Worker** (admin → Worker): whether the desktop worker is online, task counts, **failed tasks with a Retry button**, and uploads stuck for 10+ minutes.

**Test payments:** card 4242 4242 4242 4242, any future date, any CVC/ZIP. The site refuses live Stripe keys.

**Sales tax:** Stripe Tax runs at the pickup address. It shows $0 until Utah is added under Stripe → Tax → Registrations.

**Email problems:** check the website logs:
```powershell
cd $repo; npx vercel logs --scope mcbtools --since 1h
```
Look for `email "…" failed`. "Username and Password not accepted" means `SMTP_USER`/`SMTP_PASSWORD` on Vercel are wrong or still placeholders. Update them (§4.8) and redeploy.

**Checkout + admin test** (Stripe test mode; needs the site running locally with `npm run dev` in another window):
```powershell
cd "$repo\web"; npm run e2e:orders
```
Expect `ORDERS E2E OK` (50 checks, ~3 min). It makes two test orders with throwaway `@example.com` customers (never emailed), pays through a signed webhook backed by a real test-mode charge, runs every admin step including a real test refund, then deletes its data. Stripe test objects stay in the sandbox.

---

## 6. Troubleshooting

| Symptom | Look at | Usual fix |
|---|---|---|
| Site says "down for maintenance" | Is the task running? Log tail. PC asleep? | Start/restart the worker (§2); keep the PC awake (§3) |
| `updworker check` says a key problem | `worker\.env` | Paste the secret key again (§4.2), restart |
| Uploads stuck on "checking" | Admin → Worker (failed tasks, stuck uploads) | Usually network: the worker retries 3 times. After that, press **Retry** on the failed task |
| A quote failed ("slice failed") | Log line `slice … failed: …`; slicer files in `worker\work\runs\` (newest folder) | Exit −50 = model off the plate / too big. −100 = Bambu couldn't slice it. Open the STL in Bambu Studio to see why |
| Worker crashes repeatedly | `worker\work\logs\worker.log` | Run `updworker check`, then `run` in a window to watch errors |
| Site: "We couldn't start your session" | Supabase → Authentication → Sign In / Providers | Turn on **Allow anonymous sign-ins** |
| Site stuck on "Recalculating…" for minutes | Worker log; is the worker running? | Start/restart the worker; the page picks up the result by itself |
| Paid orders don't show "paid" until the customer returns to the site; Stripe → Webhooks shows **400** deliveries | Stripe → Developers → Webhooks → the `utahprinteddoodads.vercel.app` endpoint → failed event | `STRIPE_WEBHOOK_SECRET` doesn't match **this** endpoint's signing secret (another endpoint's secret, or a stray space). Re-copy it into Vercel, redeploy, then **Resend** the failed event (expect 200). Resending an already-paid order is safe |
| Customer or admin didn't get an order email | `npx vercel logs --scope mcbtools --since 1h` → `email … failed` | Fix the SMTP values on Vercel (§4.8) and redeploy. The order itself is unaffected |
| Quote page says "Quote not found" | Opened in a different browser or a private window? | Quotes only open in the browser that created them (until Phase 5) |

Known issues and workarounds: `docs/KNOWN_BUGS.md`. Project status: `docs/STATUS.md`.

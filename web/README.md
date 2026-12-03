# Website (`web/`)

Next.js 16 (App Router, cache components on) + Supabase. Local for now; Vercel (Hobby) later with the owner's OK.

> Next.js 16 differs from older versions: read `node_modules/next/dist/docs/` before changing framework-level code (see `AGENTS.md`).

## Setup
```powershell
cd web
npm install
# web\.env.local (gitignored), template .env.example. SUPABASE_SECRET_KEY = same secret key as worker\.env.
npm run dev            # http://localhost:3000
```

| Command | What |
|---|---|
| `npm run dev` | dev server on http://localhost:3000 |
| `npm test` | unit tests (pricing, spec hash parity with the worker, spec validation) |
| `npm run lint` / `npx tsc --noEmit` | lint / type check |
| `npm run build` | production build (also catches cache-components problems) |
| `npm run e2e:orders` | checkout + Stripe webhook + every admin action + real test refund, against the local dev server (37 checks). Needs Stripe test keys in `.env.local`. |
| `npm run e2e` | end-to-end API test against the dev server + live Supabase + background worker (dev server must be running). Uses throwaway password users and deletes everything it creates. |

## How it works
- **Visitor identity:** every visitor gets an anonymous Supabase session on first load (`lib/browser.ts`). **Requires "Allow anonymous sign-ins" in the Supabase dashboard.** Upgraded with an email at checkout (Phase 5).
- **Reads** go straight from the browser to Supabase with the publishable key, and RLS limits them to the visitor's own rows: upload status, file-check findings, specs, slices (without the storage path), quotes, materials, `public_config()`, `worker_online()`.
- **Writes** go through server routes (`src/app/api/**`) that check the visitor's session and ownership, then use the secret key (`lib/server.ts`, `import "server-only"`):

| Route | Does |
|---|---|
| `POST /api/uploads` | validate name/size/type, worker online, rate limit (30/hour); create the `uploads` row and a signed upload URL. The browser uploads straight to Storage. |
| `POST /api/uploads/:id/complete` | confirm the file is in Storage; queue the `filter` task |
| `POST /api/uploads/:id/units` | answer the inches/µm question (`rescale` sets `scale_applied`; `keep` sets units to mm); re-queue `filter` |
| `POST /api/uploads/:id/specs` | validate settings, save `spec_selections` (deduped by `spec_hash`, same algorithm as the worker), queue `slice` |
| `POST /api/uploads/:id/accept` | record "I accept" for WARN findings with time, IP and browser |
| `POST /api/quotes` | price the spec's finished slice (`lib/pricing.ts`, PLAN.md §4, integer cents, rates from `config`), supersede older quotes, store the quote with a frozen `rates_snapshot` |

- **Pages:** `/` (upload with an instant 3D preview and dimensions) and `/upload/[id]` (status, units question, warnings to accept, settings form with debounced re-slice, quote with line items and settings used). Checkout is Phase 5.
- **Maintenance:** a banner, and uploads are blocked, when `worker_online()` is false (DECISIONS #2).

## Dev helpers
- `scripts/demo-session.mjs create <model> <out.json>` / `delete <out.json>`: a throwaway password user with a sliced upload, for viewing the quote page before anonymous sign-ins are on. Always run `delete` afterwards.

## Admin (`/admin`, Phase 6)
- **Sign-in:** `POST /api/admin/login` emails a one-time link (Supabase `generateLink` → hashed token, sent through Gmail; same reply for any address). `/admin/auth?th=…` redeems it with `verifyOtp`. Only users with `app_metadata.role = "admin"` get a link. The owner's account was created with that role.
- **Pages:** `/admin` (order queue), `/admin/orders/[id]` (details + actions), `/admin/settings` (versioned config with price preview, materials, pickup address), `/admin/worker` (heartbeat, failed tasks + retry, stuck uploads). `instant = false` in the admin layout (private pages behind a client-side gate).
- **Routes** (all check `requireAdmin`; database calls run **as the admin**, so RLS admin policies apply and history/audit record the admin): `orders/:id/action` (state machine via `transition_order`, print attempts, Stripe refunds with an idempotency key, customer emails for ready/refused), `orders/:id/file` (signed download URLs), `orders/:id/note`, `config` (ranges in `lib/settings.ts`), `materials/:id`, `location`, `tasks/:id/retry` (service role).
- Emails are never sent to reserved test domains (`example.com`, `.test`, …), and test orders don't trigger the admin alert.

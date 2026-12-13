# Marathon Management System

Registration, WhatsApp passes, offline expo check-in and an organiser portal for a local marathon.

| Page | Who uses it |
|---|---|
| `/` | Runners: one person or a family (up to 15), one payment. No login |
| `/route` | Public route maps, water and medical points |
| `/order/<id>` | Payer: payment status, NEFT invoice |
| `/pass/<token>` | Runner or group: QR pass |
| `/volunteer` | Volunteers: sign up |
| `/volunteer/scan` | Kit counters: QR scanner, works offline |
| `/organiser` | Organisers: registrations, institutions (Excel), T-shirts, route maps, expenses, settings |

```
supabase/schema.sql   tables, constraints, RPC functions, access lockdown
supabase/migrations   later changes; run in number order after schema.sql
supabase/seed.sql     your event: date, fees, bib ranges, T-shirt stock   <- edit this
packages/shared       validation rules used by both browser and server
apps/api              Hono API
apps/web              Next.js; lite/ holds the lightweight runner pages
apps/web/styles       theme.css: every colour and font, light and dark
scripts/start.mjs     runs website + API together as one hosted service
render.yaml           free demo on Render; render.production.yaml is the live site
```

## Try it without any accounts

You need Node 22+ and a local PostgreSQL with an **empty** database whose name ends in `_test`. It is erased on every start.

```powershell
npm install
```
```powershell
$env:TEST_DATABASE_URL = "postgres://postgres:YOUR_PASSWORD@localhost:5432/marathon_test"
```

In that terminal run `npm run demo -w apps/api`. In a second one, create `apps/web/.env.local`:

```
NEXT_PUBLIC_API_URL=http://localhost:8787
```

then run `npm run dev:web` and open http://localhost:3000. Organiser login: `admin@example.test` / `password`. Aadhaar numbers that pass the check, for testing: `2000 0070 0019`, `2000 0070 0026`, `2000 0070 0035`. Pay and NEFT both work: the demo asks you to confirm instead of opening Razorpay.

`npm test` runs the test suite against the same database (stop the demo first).

## Host the demo on Render (free, no other accounts)

It runs the whole system with sample data. Payments, WhatsApp and Supabase are stand-ins, and a yellow bar says so on every page. **Do not collect real registrations on it.**

1. Put this folder in a GitHub repository.
2. In [Render](https://dashboard.render.com): **New > Blueprint**, connect the repository, **Apply**. It reads `render.yaml` and creates one web service and one database.
3. When the service is live, open its address. Organiser portal: `/organiser`, email `admin@example.test`. The password is `DEMO_ADMIN_PASSWORD`, under the service's **Environment** tab.

Try this: register and press Pay (a box asks you to confirm the demo payment), open the pass on one phone, sign up at `/volunteer`, approve yourself in `/organiser` under People, then scan the pass with another phone at `/volunteer/scan`.

On the free plan the service sleeps after 15 quiet minutes and takes about a minute to wake. Registrations survive that, but uploaded receipts do not. Render deletes a free database about 30 days after creation.

## Set up for real

### 1. Supabase
1. Create a project in the **Mumbai (ap-south-1)** region.
2. SQL Editor: run `supabase/schema.sql`, then `supabase/migrations/002_organiser_portal.sql`.
3. Edit `supabase/seed.sql` (event, fees, ages, bibs, stock) and run it. Type the bank account in the portal under Settings, not in this file, so it never reaches Git.
4. Authentication > Sign In / Providers: turn **off** "Allow new users to sign up".
5. Authentication > Users > Add user, for the **first** Admin only. Then in the SQL Editor:
   ```sql
   insert into organisers (user_id, email, full_name, role)
   select id, email, 'Your Name', 'ADMIN' from auth.users where email = 'organiser@example.com';
   ```
   That Admin adds everyone else in the portal, under People.
6. Authentication > URL Configuration: add `https://YOUR-SITE/organiser/reset` to the redirect URLs. "Forgot password" emails need it.
7. Authentication > Emails: connect your own SMTP service. Supabase's built-in one sends only a few emails an hour.

The SQL also creates the private `receipts` and `routes` buckets.

**Already running an older version?** Back up the database, then run only `002_organiser_portal.sql`. People registered before it keep their last 4 digits; an Admin can add the full number with Edit.

### 2. API
Copy `apps/api/.env.example` to `apps/api/.env` and fill it in. Run locally with `npm run dev:api`.

**Keep a copy of `AADHAAR_KEY` outside the server.** It encrypts the Aadhaar numbers. If it is lost, nobody can read them; if it is changed, the API refuses to start.

**Host it on Render:** once you have the Supabase and Razorpay values, choose **New > Blueprint** and set the Blueprint path to `render.production.yaml`. Render asks for each value. Website and API run as one service, with the API at `https://YOUR-SITE/api`. It uses the paid Starter plan, because a free service sleeps and would miss payment webhooks.

With your own domain, also set `WEB_ORIGIN` to `https://your-domain` in the Environment tab, so that WhatsApp links use it.

**Other hosts:** build with `npm ci --include=dev && npm run build`, start with `npm start`, health check `/api/healthz`. Set `NEXT_PUBLIC_API_URL=/api` before building, and `WEB_ORIGIN` when running. To host the two parts separately, start the API alone with `npm run start -w apps/api`.

### 3. Razorpay
1. Put the **test** keys in the API's environment.
2. Account & Settings > Payment capture: set **automatic capture**. Authorized-only payments are never confirmed, and Razorpay refunds them.
3. Webhooks > Add: URL `https://YOUR-SITE/api/webhooks/razorpay`, your `RAZORPAY_WEBHOOK_SECRET`, event **`payment.captured`**.
   To receive webhooks on your own computer, expose port 8787 with a tunnel such as `cloudflared`.
4. Make a test payment. After KYC, switch to live keys and create the webhook again in live mode.

### 4. WhatsApp
Keep `WHATSAPP_PROVIDER=log` until the template is approved. Create one **Utility** template, `registration_confirmed`, language English, with an **image header** and this body:

> Hello {{1}}, your registration for {{2}} is confirmed. Order {{3}}. Bib numbers: {{4}}. Open your pass here: {{5}} and show the QR code at the expo to collect your kit.

- **Meta Cloud API**: `WHATSAPP_PROVIDER=meta`, phone number ID, and a permanent System User token.
- **AiSensy**: `aisensy`. Create an API campaign for the template; `WHATSAPP_TEMPLATE` is the *campaign* name.
- **Interakt**: `interakt`, and the API key from Developer Settings.

A new provider needs one function, in `apps/api/src/services/whatsapp.ts`.

### 5. Website
With `render.production.yaml` there is nothing more to do. For local work, copy `apps/web/.env.example` to `apps/web/.env.local`. If you host the website apart from the API (on Vercel, for example), set the root directory to `apps/web`, add the same variables, and set the API's `WEB_ORIGIN` to the website's exact address. Both must share one domain (`run.example.com` and `api.example.com`), otherwise the organiser login cookie is not sent.

**https is required**: phones refuse camera access and offline mode without it.

## Before registration opens
- [ ] A live ₹1 test: set a fee to `100` paise, pay, receive the WhatsApp pass, refund it, restore the fee
- [ ] One NEFT order, approved end to end
- [ ] One "Forgot password" email received and used
- [ ] Set `CLIENT_IP_HEADER` if you are not on Render, or all visitors share one rate limit. Limits are kept in memory, so run **one** API process. An address may place 40 orders in 10 minutes; raise it in `apps/api/src/routes/public.ts` if many people register from one office or college network
- [ ] Use a paid Supabase plan for the registration months: free projects pause when idle and have no daily backups

## At the expo
1. Each counter volunteer signs in **once on good internet** and waits for "N runners on this phone".
2. Turn on airplane mode, reload the page and scan one pass, to prove offline mode works on that phone.
3. Tick what the counter gives out: bibs, T-shirts or both.
4. Phones sync by themselves every 30 seconds when there is signal. Do not sign out while the header says "to send".
5. Paid after the last sync? That runner is not on an offline phone yet. Find a signal and press Sync now.

## Common jobs (SQL Editor)
Fees, places, sizes and registration dates are in the portal under Settings.
```sql
update bib_inventory set status = 'BLOCKED' where bib_number in ('B0001');      -- hold a VIP bib
update volunteers set pin_hash = (select pin_hash from volunteers where phone = '9000000001')
  where phone = '9000000002';                                                   -- forgotten PIN: copy a known one
```

## How the hard parts work
- **Double taps and retries.** The browser keeps one `idempotency_key` per form content, even across reloads. The database has a UNIQUE constraint on it, so a repeat returns the first order.
- **Bibs** are assigned only inside `settle_order`, after payment, with `FOR UPDATE SKIP LOCKED`. The webhook, the checkout callback and NEFT approval all go through it, and `UNIQUE(razorpay_payment_id)` makes redelivery harmless.
- **T-shirt sold out during payment.** The runner is confirmed with a bib and marked `SIZE_SWAP_REQUIRED`. Adding stock serves them automatically.
- **Money is never dropped.** A late payment on an expired order is honoured. A double payment, a wrong amount or a missing bib is flagged under Orders > Need attention. Refunds are made by you, in Razorpay.
- **One Aadhaar, one registration.** A UNIQUE constraint covers public and bulk registrations, paid or being paid. The form also checks before payment. An abandoned checkout releases the number again. The mobile number may repeat.
- **WhatsApp** messages are queued in the same transaction that confirms the order and retried up to 6 times.
- **Aadhaar** is stored encrypted (AES-256-GCM), with a keyed fingerprint for the uniqueness check. Passes, orders and WhatsApp show `XXXX-XXXX-1234`. Only Admins see the full number, in one person's details and in downloads, and both are logged.
- **Organiser access** is checked by the API on every request. The session is an HttpOnly cookie that ends after 12 hours, or at once when an Admin removes the person.
- **Two offline counters, same runner.** The first to sync counts; the second appears under T-shirts > Handover conflicts.

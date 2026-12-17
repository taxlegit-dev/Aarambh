# Aarambh Revamp

TaxLegit's company-registration portal. Clients pay, upload documents and track progress; the CS team reviews and processes everything from a dashboard.

**Flow:** deal created → ₹2,000 booking (WhatsApp link) → name application → name approved (login sent, portal locked) → 50% payment → portal unlocks → company details + documents (one upload button) → CS review → incorporation → balance fee.

**Tech:** Next.js 15 · TypeScript · Tailwind 4 · PostgreSQL (Supabase) with Drizzle · AWS S3 · OpenAI (reads documents) · Razorpay · SmartPing WhatsApp · Zoho CRM (optional).

> ⚠️ Never copy files from the old `taxlegitmvp-main` project into this one. Its `init` and `tailwind.config.js` contain hidden malicious code. `npm run check:integrity` checks for this.

---

## Quick start (local)

You need **Node.js 22** and **Git**.

```bash
# 1. Get the code
git clone <REPO_URL> aarambh-revamp
cd aarambh-revamp

# 2. Install (never run scripts during install)
npm ci --ignore-scripts

# 3. Settings
cp .env.example .env        # Windows: copy .env.example .env
```

**4. Fill in `.env`.** These are enough to start:

| Setting | Where to get it |
|---|---|
| `DATABASE_URL` | Supabase → Project Settings → Database → **Transaction pooler** (port 6543); add `?pgbouncer=true` at the end |
| `DIRECT_URL` | Same page → **Direct connection** (port 5432) |
| `SESSION_SECRET` | Run `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `APP_URL` | `http://localhost:3000` |
| `DEV_TOOLS` | `1` locally (enables a test payment page). **Never in production.** |

```bash
# 5. Create the tables
npm run db:migrate

# 6. Create your admin login (prints a one-time password)
npm run create-admin -- --email you@taxlegit.com --name "Your Name"

# 7. Start
npm run dev
```

Open:
- **Client portal:** http://localhost:3000
- **CS dashboard:** http://localhost:3000/cs/login

Try it: in the CS dashboard click **New application**. Without a SmartPing key, every WhatsApp message (with the client's login link) is printed in the terminal running `npm run dev`. Open that link to see the client side.

---

## Connect the services

Add these to `.env` when you have them. Without them the app still runs: WhatsApp messages are logged as "skipped", payments use the test page.

| Service | Settings | Setup |
|---|---|---|
| **AWS S3** (documents) | `AWS_REGION`, `S3_BUCKET` (+ `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` unless the server has an IAM role) | Private bucket in `ap-south-1`. Add CORS: allow `POST` from your site URL. IAM user or role with `s3:PutObject` and `s3:GetObject` on that bucket only. Locally use MinIO instead, see [Local file storage](#local-file-storage-minio). |
| **OpenAI** (reads PAN/Aadhaar/bills) | `OPENAI_API_KEY`, `OPENAI_MODEL` (default `gpt-4o-mini`) | One call per uploaded file. |
| **Razorpay** | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Dashboard → Webhooks → URL `https://<your-site>/api/webhooks/razorpay`, events `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled`. See [Payments](#payments-razorpay). |
| **UPI QR** (optional) | `STATIC_UPI_QR_URL`, `STATIC_UPI_ID` | QR payments are confirmed by CS (“Record payment received”). |
| **WhatsApp** (SmartPing) | `SMARTPING_AUTH_KEY`, `SMARTPING_LANG`, `SMARTPING_WEBHOOK_SECRET` | Get the templates listed in [WhatsApp templates](#whatsapp-templates) approved in SmartPing, and set the delivery-report callback URL. |
| **Reminders + payment check** | `CRON_SECRET` | Call `/api/cron/reminders` every 30 minutes (see [Deploy](#deploy)). It also confirms any payment whose webhook was missed. |
| **Zoho CRM** | `ZOHO_*` | See [Zoho CRM](#zoho-crm). Until connected, create applications in the CS dashboard. |

Fees: booking is `BOOKING_AMOUNT` (₹2,000). The total comes from the application; 50% of the total unlocks the portal and the rest is the balance (₹15,000 → 2,000 + 7,500 + 5,500).

---

## Deploy

**With Docker (EC2 or any server):**
```bash
docker build -t aarambh-revamp .
docker run -d --name aarambh --env-file .env -p 3000:3000 --restart unless-stopped aarambh-revamp
docker exec aarambh npx tsx scripts/migrate.mts
```

**Without Docker:**
```bash
npm ci --ignore-scripts && npm run build && npm run db:migrate && npm start
```

Then:
1. Put Nginx (or a load balancer) with **HTTPS** in front of port 3000.
2. Set `APP_URL` to the real address. Remove `DEV_TOOLS`.
3. Add the reminder job to the server's crontab:
   ```
   */30 * * * * curl -fsS -H "Authorization: Bearer <CRON_SECRET>" https://<your-site>/api/cron/reminders > /dev/null
   ```
4. Health check: `GET /api/health`. Settings in the CS dashboard shows when the cron job last ran and warns if it stops.

---

## Before every commit

```bash
npm run verify    # integrity check + typecheck + tests + build
```
GitHub Actions runs the same checks on every push (`.github/workflows/ci.yml`).

---

## Payments (Razorpay)

Every WhatsApp message carries an **evergreen link** `APP_URL/pay/<signed token>`, never the raw Razorpay link. Opening it shows "already paid", or goes to the current Razorpay link, creating a new one if the old one expired. A WhatsApp link therefore never goes dead.

A payment is confirmed by whichever of these arrives first, all through the same checks (amount, currency, signature) and the same safe, one-transaction confirm:

1. **Webhook** `POST /api/webhooks/razorpay`: signature-checked, each event processed once.
2. **Return page** `/pay/return`: Razorpay sends the client here after paying. The URL's signature is checked and the status is then read from Razorpay's API (a hand-made URL can't mark anything paid). No login needed.
3. **Payment check** in the 30-minute cron job: asks Razorpay about open links, so a missed webhook is caught.

| Situation | What happens |
|---|---|
| Invalid webhook signature | 401, nothing stored |
| Same event delivered twice, or reported by webhook + return page + cron | Confirmed once; one receipt |
| Crash while confirming | Nothing is half-saved; Razorpay's retry (or the cron) completes it |
| Payment failed | Nothing changes; the client can retry on the same link |
| Payment pending (UPI not finished) | Return page shows "Confirming" and refreshes; confirmed when Razorpay reports it paid |
| Wrong amount or currency | Not confirmed; **Payment needs attention** banner for CS |
| Link expired | Marked expired; the `/pay/` link makes a new one on the next tap |
| Paid twice (old link, or after CS recorded a QR payment) | Not applied twice; **Payment needs attention** banner asks CS to refund from the Razorpay dashboard |

### Testing payments end to end on your PC
1. Start a tunnel so your phone and Razorpay can reach the app: `cloudflared tunnel --url http://localhost:3000`. Put the `https://….trycloudflare.com` address in `APP_URL` and restart `npm run dev`.
2. Razorpay **test mode** → Webhooks → add `<tunnel>/api/webhooks/razorpay` with `RAZORPAY_WEBHOOK_SECRET` and the three events above. (Optional: the return page and the cron confirm payments even without it.)
3. CS dashboard → **New application** with your own mobile number. The booking request arrives on WhatsApp.
4. Tap the link and pay with test UPI `success@razorpay` (or `failure@razorpay` to see a failure). You land on "Payment received", the application moves to **Name application**, and the receipt arrives on WhatsApp.
5. To run the payment check by hand: `curl -H "Authorization: Bearer <CRON_SECRET>" <APP_URL>/api/cron/reminders`.

The tunnel address changes each time cloudflared starts: update `APP_URL` and the Razorpay webhook URL when it does.

---

## Local file storage (MinIO)

MinIO is an S3-compatible store that runs on your PC, so documents never need AWS during development. The same code talks to AWS S3 in production; only settings change.

```bash
docker compose up -d        # starts MinIO (console: http://localhost:9001)
npm run storage:init        # creates the private bucket, once
```

| Setting | Local (MinIO) | Production (AWS S3) |
|---|---|---|
| `S3_ENDPOINT` | `http://localhost:9000` | *(empty)* |
| `S3_BUCKET` | `aarambh-docs` | your bucket |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | any values (they are also MinIO's login) | IAM user keys, or empty with an EC2 IAM role |

MinIO Inc. no longer publishes free images, so `docker-compose.yml` uses the community-maintained build `pgsty/minio`, pinned to an exact digest. Uploads from a phone through the tunnel can't reach `localhost:9000`; test uploads on the PC's browser.

---

## WhatsApp templates

Create and get one WhatsApp template approved in SmartPing per row. The template placeholders `{{1}}`, `{{2}}`… must follow this order. Names can be changed with the `WA_*` settings; `SMARTPING_LANG` must match the language the templates were approved in.

| Campaign | Placeholders in order |
|---|---|
| `aarambh_booking_request` | name, company, amount, pay link |
| `aarambh_booking_followup` | name, amount, pay link |
| `aarambh_booking_receipt` | name, amount, receipt link |
| `aarambh_name_rejected` | name, reason, portal link |
| `aarambh_advance_request` | name, approved name, amount, pay link, login ID, password, portal link |
| `aarambh_portal_unlocked` | name, company, portal link |
| `aarambh_docs_pending` | name, count, missing list, portal link |
| `aarambh_doc_rejected` | name, document, reason, portal link |
| `aarambh_docs_complete` | name, company |
| `aarambh_final_request` | name, amount, pay link |
| `aarambh_payment_receipt` | name, amount, payment for, receipt link |
| `aarambh_payment_link` | name, amount, payment for, pay link |
| `aarambh_login_link` | name, portal link |

Meta must approve each template; that takes a few days, so submit them early.

### Delivery reports and STOP replies
Set `SMARTPING_WEBHOOK_SECRET` (16+ characters) and, in SmartPing, the callback/webhook URL to
`<APP_URL>/api/webhooks/whatsapp?secret=<SMARTPING_WEBHOOK_SECRET>`.
- Each message's status (sent → delivered → read, or failed with the reason) shows in the application's activity and in Settings → Recent WhatsApp messages.
- A client who replies **STOP** gets no more automatic reminders and the application is flagged "please call"; **START** opts them back in. Any other reply appears in the application's activity.
- Every callback body is stored, so if SmartPing's format differs from what the portal reads, the payload is visible in Settings → Recent webhook problems ("No delivery report or reply recognised").
- **Settings → Send test message** sends the login-link template to any number to check the connection.

---

## Zoho CRM

Everything below can be checked from **CS dashboard → Settings** (admin only): which settings are set, when Zoho last called, updates waiting or refused, and a **Test Zoho connection** button that signs in, checks that every `ZOHO_FIELD_*` exists on Deals and (optionally) reads one deal.

### 1. Fields on the Deals module
Create these (API names can differ; put yours in the `ZOHO_FIELD_*` settings):

| Setting | Default API name | Type | Written by the portal |
|---|---|---|---|
| `ZOHO_FIELD_STAGE` | `Aarambh_Stage` | Single line | The stage label on every change (e.g. "50% payment pending (locked)") |
| `ZOHO_FIELD_BOOKING` / `_ADVANCE` / `_FINAL` | `Booking_Payment`, `Advance_Payment`, `Final_Payment` | Single line or picklist with `Paid` | `Paid` when the payment is confirmed (Razorpay or CS), not when Zoho itself reported it |
| `ZOHO_FIELD_DOCS_PENDING` | `Docs_Pending` | Number | Documents still missing |

### 2. Write-back (portal → Zoho)
1. [api-console.zoho.in](https://api-console.zoho.in) → **Self Client** → copy the client id and secret into `ZOHO_CLIENT_ID` / `ZOHO_CLIENT_SECRET`.
2. Generate a code with scope `ZohoCRM.modules.deals.ALL,ZohoCRM.settings.fields.READ` and exchange it once for a refresh token:
   `curl -X POST "https://accounts.zoho.in/oauth/v2/token?grant_type=authorization_code&client_id=…&client_secret=…&code=…"` → put `refresh_token` in `ZOHO_REFRESH_TOKEN`.
3. Accounts outside India: change `ZOHO_ACCOUNTS_URL` / `ZOHO_API_URL` (`.com`, `.eu`…).

Updates are saved in the `crm_outbox` table with the change they describe and sent straight away. If Zoho is down or refuses a field, the 30-minute cron retries with back-off (up to 10 times); Settings shows what Zoho refused and has **Retry Zoho updates now**.

### 3. Webhooks (Zoho → portal)
Workflow rules → **Webhook**, method POST. The secret goes in a header `X-Webhook-Secret: <ZOHO_WEBHOOK_SECRET>`, or, if your Zoho edition can't set headers, in the URL: `…?secret=<ZOHO_WEBHOOK_SECRET>`. The body may be raw JSON, form data or URL parameters; numbers like `15,000.00` and phones like `+91 98765-43210` are fine.

| Rule | URL | Fields |
|---|---|---|
| Deal created (or stage "Won"/"Onboarding") | `/api/integrations/zoho/deal-created` | `dealId`, `clientName`, `phone`, `email`, `companyType`, `state`, `proposedNames` (separated by `;` or `,`), `totalFee` (rupees), `directorsCount` |
| Payment field set to Paid by sales (QR / bank) | `/api/integrations/zoho/payment-confirmed` | `dealId`, `kind` (`BOOKING`, `ADVANCE`/`50%`, `FINAL`/`Balance`), `reference` (UTR) |

A webhook with a missing or wrong field gets a 400 with the reason, and the body is kept under Settings → **Recent webhook problems**. The same deal sent twice creates one application.

---

## Where things are

| Folder | What |
|---|---|
| `src/app/app` | Client portal pages |
| `src/app/cs` | CS dashboard pages and actions |
| `src/app/api` | Uploads, file viewing, webhooks, cron |
| `src/services` | Workflow logic: payments, names, documents, reminders, WhatsApp, Razorpay, S3, OpenAI, Zoho |
| `src/domain` | Business rules: fees, stages, checklist, reminder timing |
| `src/db` | Database schema and migrations |
| `tests` | Unit and full-workflow tests |
| `docs/IMPLEMENTATION_PLAN.md` | Full plan and decisions |

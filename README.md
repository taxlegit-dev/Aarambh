# Aarambh Revamp

TaxLegit's company-registration portal. Clients pay, upload documents and track progress; the CS team reviews and processes everything from a dashboard.

**Flow:** deal created → ₹2,000 booking (WhatsApp link) → name application → name approved (login sent, portal locked) → 50% payment → portal unlocks → company details + documents (one upload button) → CS review → incorporation → balance fee.

**Tech:** Next.js 15 · TypeScript · Tailwind 4 · PostgreSQL (Supabase) with Drizzle · AWS S3 · OpenAI (reads documents) · Razorpay · AiSensy WhatsApp · Zoho CRM (optional).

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

Try it: in the CS dashboard click **New application**. Without an AiSensy key, every WhatsApp message (with the client's login link) is printed in the terminal running `npm run dev`. Open that link to see the client side.

---

## Connect the services

Add these to `.env` when you have them. Without them the app still runs: WhatsApp messages are logged as "skipped", payments use the test page.

| Service | Settings | Setup |
|---|---|---|
| **AWS S3** (documents) | `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `S3_BUCKET` | Private bucket in `ap-south-1`. Add CORS: allow `POST` from your site URL. IAM user with `s3:PutObject` and `s3:GetObject` on that bucket only. |
| **OpenAI** (reads PAN/Aadhaar/bills) | `OPENAI_API_KEY`, `OPENAI_MODEL` (default `gpt-4o-mini`) | One call per uploaded file. |
| **Razorpay** | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Dashboard → Webhooks → URL `https://<your-site>/api/webhooks/razorpay`, event `payment_link.paid`. |
| **UPI QR** (optional) | `STATIC_UPI_QR_URL`, `STATIC_UPI_ID` | QR payments are confirmed by CS (“Record payment received”). |
| **WhatsApp** (AiSensy) | `AISENSY_API_KEY` | Create the campaigns listed in [WhatsApp templates](#whatsapp-templates). |
| **Reminders** | `CRON_SECRET` | Call `/api/cron/reminders` every 30 minutes (see [Deploy](#deploy)). |
| **Zoho CRM** (later) | `ZOHO_*` | See [Zoho](#zoho-crm-optional). Until connected, create applications in the CS dashboard. |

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
4. Health check: `GET /api/health`.

---

## Before every commit

```bash
npm run verify    # integrity check + typecheck + tests + build
```
GitHub Actions runs the same checks on every push (`.github/workflows/ci.yml`).

---

## WhatsApp templates

Create one AiSensy **API campaign** per row. The template placeholders `{{1}}`, `{{2}}`… must follow this order. Names can be changed with the `WA_*` settings.

| Campaign | Placeholders in order |
|---|---|
| `aarambh_booking_request` | name, company, amount, pay link, portal link |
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

---

## Zoho CRM (optional)

- **Deal created:** workflow webhook `POST /api/integrations/zoho/deal-created`, header `X-Webhook-Secret: <ZOHO_WEBHOOK_SECRET>`, body
  `{"dealId","clientName","phone","email","companyType","state","proposedNames","totalFee","directorsCount"}`
- **QR/bank payment marked paid by sales:** `POST /api/integrations/zoho/payment-confirmed` with `{"dealId","kind":"BOOKING|ADVANCE|FINAL","reference"}`
- **Back to Zoho:** Razorpay-link payments mark the deal field as `Paid`. Needs `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN` and the field names in `ZOHO_FIELD_*`.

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

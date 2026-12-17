# Changes: `Feat/whatsapp-flow-phase1`

Compares commit `38066a1` ("whatsapp flow initial payment, razorpay, minio") with the previous version `a526148` ("Aarambh Revamp: initial version"), plus the uncommitted changes in the working tree.

**Size:** 32 files changed, +2,716 / −262 lines (about 1,500 of the added lines are the generated Drizzle snapshot).

## Summary

| Area | Before | After |
|---|---|---|
| WhatsApp provider | AiSensy (campaigns) | SmartPing / RML Connect (approved templates) |
| Link sent to the client | Raw Razorpay short URL | Signed link `APP_URL/pay/<token>` that keeps working after the Razorpay link expires |
| How a payment is confirmed | Webhook only | Webhook, return page `/pay/return`, or the 30-minute cron check, whichever arrives first |
| Confirming a payment | Several separate writes | One database transaction, safe to repeat |
| Paid twice / wrong amount | Wrong amount logged in the audit only; paying twice was not detected | `paymentAlert` banner for CS, with a "Mark resolved" button |
| File storage | AWS S3 only, access keys required | AWS S3 or local MinIO, chosen by settings; keys optional (IAM role) |

---

## 1. WhatsApp: AiSensy → SmartPing

- **`src/services/whatsapp.ts`**: messages are now sent to `https://apis.rmlconnect.net/wba/v1/messages` as a `media_template` with `template_name`, `lang_code` and the body values.
  - `campaignName()` renamed to `templateName()`.
  - New `templateValue()` replaces line breaks and tabs and squeezes repeated spaces, because WhatsApp rejects template values that contain them. Values are cut at 1,000 characters.
  - New phone check: only 10-digit Indian mobile numbers (`^[6-9]\d{9}$`) are sent; anything else is logged as `FAILED`.
  - `userName` is no longer sent to the provider; it stays in the function's inputs.
- **The `bookingRequest` template drops from 5 values to 4.** The portal link was removed; the pay link is now the signed `/pay/` link.
- **Env:** `AISENSY_API_KEY` is removed. New settings: `SMARTPING_AUTH_KEY` and `SMARTPING_LANG` (default `en`).

**Impact:** every deployment needs the new env vars. The templates must be approved in SmartPing, and `aarambh_booking_request` must have exactly 4 placeholders.

## 2. Payments: rebuilt (`src/services/payments.ts`, `src/services/razorpay.ts`)

### New features
- **Signed pay link that never expires for the client:** `payUrl()` and `parsePayToken()`. The token is the application id, a kind code (`b`/`a`/`f`) and a 24-hex HMAC.
  - New page **`src/app/pay/[token]/page.tsx`** handles it. It shows "Already paid" with the receipt, "closed" or "nothing to pay right now", or redirects to the current Razorpay link and makes a new one if needed.
  - It is rate-limited per IP (60 requests per 10 minutes).
  - All WhatsApp messages now use this link: booking, follow-ups, advance (name approved), final and resend.
- **Return page `src/app/pay/return/page.tsx`:** Razorpay's `callbackUrl` changes from `/app?paid=…` to `/pay/return`.
  - The URL's signature is checked with the new `verifyCallbackSignature()`.
  - The page then reads the real status from Razorpay with the new `fetchPaymentLink()`, so a hand-made URL cannot mark anything paid.
  - It works without login. A "confirming" state refreshes itself every 10 seconds.
- **Shared status screen:** `src/app/pay/PayStatus.tsx`.
- **Cron check for missed webhooks:** `reconcileOpenPayments()` runs at the start of `/api/cron/reminders`. It checks up to 50 open links, least recently checked first, so a payment whose webhook was missed is confirmed before any payment reminder goes out.
- **One place to apply Razorpay's status:** `syncPaymentLink()` is used by the webhook, the return page and the cron check.
  - It matches the link by Razorpay link id, or falls back to our reference id.
  - It checks currency, amount and amount paid before confirming anything.
  - It returns `paid | already_paid | duplicate | pending | closed | mismatch | unmatched`.
- **`PAYABLE_STAGES`:** one table of the stages in which each payment may be requested.

### Changed behaviour
- **`confirmPayment()` now runs in one database transaction.** The payment row, the stage change, the audit log and cancelling other open links all happen together or not at all. WhatsApp messages, Zoho updates and Razorpay link cancellations run after the commit.
  - It returns `{ alreadyPaid, duplicate, payment }`.
  - **Paid twice** means a second Razorpay payment after a link was paid, or after CS recorded a QR payment. It is not applied again; `applications.payment_alert` is set, `needsCall` is turned on, and a `payment.duplicate_refund_needed` audit entry is written.
  - Passing a `paymentRequestId` that does not belong to the application now throws `PAYMENT_MISMATCH`.
  - When CS records a QR payment, the open Razorpay link is now cancelled.
- **`ensureActivePayment()`:**
  - The `{ notifyOnReissue }` option is gone, and so is the automatic "new link" WhatsApp message. The `/pay/` link already handles expiry.
  - It never returns `null` now.
  - It is safe when two requests arrive at once: it retries up to 3 times and waits while another request is still creating the link. If it still can't get a link, it throws `LINK_IN_PROGRESS`.
- **`createRequest()`** uses `onConflictDoNothing()` because of the new "one open link" unique index, and returns `null` when it loses the race.
- **Webhook `src/app/api/webhooks/razorpay/route.ts`:**
  - Handles `payment_link.paid`, `.expired` and `.cancelled`; it previously handled only `.paid`.
  - Rejects bodies larger than 1 MB with 413, and bad JSON with 400.
  - When the event-id header is missing, the event key is a SHA-256 hash of the body.
  - It answers 200 for errors a retry can't fix, so Razorpay doesn't disable the webhook, and 500 only for temporary failures.
- **`finishEvent()`** (`src/services/webhooks.ts`) takes a new `retryable` flag. Permanent errors are now marked as processed.
- **`razorpayConfigured()`** logs a warning once when `rzp_test_` keys are used in production.
- **CS dashboard:**
  - New "Payment needs attention" banner, with `clearPaymentAlertAction` and `clearPaymentAlert()`.
  - The "Please call the client" banner is hidden while a payment alert is showing.
- **Dev pay page** now redirects to the `/pay/` link instead of `/app?paid=…`.

### Removed
- The `notifyOnReissue` option and the automatic reissue message.
- The amount check that lived in the webhook handler; it moved into `syncPaymentLink()`.
- The portal link in the booking-request message.

## 3. Database

- **Migration `0001_payment_safety.sql`:**
  - Adds `applications.payment_alert` (text).
  - Adds `payment_requests.checked_at` (timestamptz).
  - **Changes existing data:** where an application has several open (`CREATED`) links for the same payment kind, all but the newest are set to `EXPIRED`.
  - New partial unique index `payment_requests_one_open_uq` on (`application_id`, `kind`) `WHERE status = 'CREATED'`.
  - New unique index `payment_requests_rzp_payment_uq` on `razorpay_payment_id`. The migration will fail if existing rows already repeat a Razorpay payment id.
- **`src/db/index.ts`:** new `Tx` and `DbOrTx` types. `changeStage()`, `audit()` and `latestOfKind()` take an optional `exec` argument so they can run inside the caller's transaction.

## 4. File storage: S3 or MinIO

- **`src/services/s3.ts`:** new `storageClientConfig()`.
  - When `S3_ENDPOINT` is set (MinIO): uses that endpoint, path-style URLs, and checksums only when required.
  - Access keys are optional; without them the SDK uses the server's IAM role.
  - Only `S3_BUCKET` is required now.
- **New `docker-compose.yml`:** MinIO from `pgsty/minio`, pinned to an exact digest.
  - Its ports are bound to `127.0.0.1` only.
  - CORS allows the app's origin.
  - The data is kept in a Docker volume, with a health check.
- **New `scripts/storage-init.mts`** and the `npm run storage:init` script create the private bucket.
- **Env:** new `S3_ENDPOINT`, which must be a valid URL or left empty.

## 5. Docs and config

- **README:** WhatsApp is now SmartPing. New sections "Payments (Razorpay)" (a table of each situation and what happens, plus steps to test end to end with cloudflared) and "Local file storage (MinIO)".
- **`.env.example`:** updated with the new and removed settings above, plus a note listing the Razorpay webhook events to subscribe to.

## 6. Tests

- **New `tests/integration/payments.test.ts` (about 300 lines), covering:**
  - the signed booking link and its token
  - a bad webhook signature
  - the same event delivered twice
  - a lower amount than requested
  - links that aren't ours
  - expired links
  - rollback when confirming fails midway
  - paying twice (on an old link, and after a QR payment)
  - the return-page signature check
  - the cron check catching missed webhooks
  - two requests at once creating only one live link
- **New `tests/unit/storage.test.ts`:** settings for MinIO and for AWS.
- **`tests/integration/workflow.test.ts`:** now expects no WhatsApp message when a link is reissued.

## 7. Uncommitted working-tree changes

- **New `scripts/load-env.mts`:** loads `.env` with `process.loadEnvFile`, if the file exists. This needs Node ≥ 20.12.
- **`scripts/migrate.mts` and `scripts/create-admin.mts`:** now import `./load-env.mts`, so `npm run db:migrate` and `npm run create-admin` read `.env` on their own.

---

## What to do before deploying

1. Update the environment: remove `AISENSY_API_KEY`; add `SMARTPING_AUTH_KEY`, `SMARTPING_LANG`, and `S3_ENDPOINT` (empty in production).
2. Get all WhatsApp templates approved in SmartPing. `aarambh_booking_request` must have **4** placeholders.
3. In Razorpay, subscribe the webhook to `payment_link.expired` and `payment_link.cancelled` as well as `.paid`.
4. Run `npm run db:migrate`. First check that no two rows repeat a `razorpay_payment_id`, and know that duplicate open links will be set to expired.
5. Make sure the cron job calls `/api/cron/reminders` every 30 minutes; it now also catches missed payments.
6. Links sent before this change (raw Razorpay URLs) keep working until they expire. Payments made through them are still confirmed by the webhook or the cron check.

## Small observations

- A section comment in `payments.ts` says "Razorpay → FlowIQ"; it probably should say Aarambh.
- `storage:init` uses `tsx --env-file=.env`, which stops with an error if `.env` is missing. The new `load-env.mts` approach used by the other scripts handles a missing file.
- The rate limits on `/pay/*` are kept in memory, so each server instance counts separately and a restart resets them.

# Aarambh Onboarding — Implementation Plan

**Status:** Built and in testing. Sections 0–11 are the original plan, kept as written. Section 12 records the decisions and the first build; **section 13 is the current state** (what changed since, and what is still open).
**Scope:** A new, separate website that runs the approved workflow. Part A covers sales and payment checkpoints. Part B starts once the portal unlocks and covers documents, reminders and the CS team. It must look like the existing Aarambh website.
**References:** the existing code in `C:\dev\aarambh\taxlegitmvp-main` and the approved design canvas, *Aarambh Revamp — Onboarding Workflow & UI*.

---

## 0. Step zero: security finding (blocks everything else)

Two files in the existing project hide about 20 KB of obfuscated JavaScript after a long run of spaces, so it is invisible in a normal editor:

| File | Runs when |
|---|---|
| `taxlegitmvp-main/init` | `package.json` runs `node init` before every `npm run dev`, `npm run build` and `npm run start` |
| `taxlegitmvp-main/tailwind.config.js` | whenever a tool loads the Tailwind config |

The code rebuilds and runs hidden instructions using Node's `require` and `Function` constructor. This is the pattern used by malware that is planted in JavaScript config files to run on developer machines and build servers. It was not run during this analysis. The local copy has no `node_modules` and no `.tmp` folder (which `init` creates), so it has probably not run on this PC. No other file in `C:\dev\aarambh` contains it.

**Actions before Phase 1 (owner: you or the dev lead):**
1. In the GitHub repository, find the commit that added the hidden code, and its date and author.
2. List every machine that ran `npm run dev/build/start` after that date: developer PCs, the cPanel/EC2 server, any CI.
3. Rotate every secret the site uses: `DATABASE_URL` password, `JWT_SECRET`, `NEXTAUTH_SECRET`, AWS keys, Razorpay, AiSensy, SmartPing, Surepass, Google and OpenAI keys. Check the affected machines.
4. Clean the existing repository: remove the hidden code and drop `node init` from the scripts.
5. `.env.example` has a comment line that looks like a password or passcode fragment. Remove it from the repository and its history.

**For the new site:** it is created from scratch. No file is copied from the old project, only design values (colours, font, spacing) and logic that has been read and rewritten. Section 9 adds CI checks against this kind of injection.

---

## 1. Phase 1: analysis of the existing codebase

### 1.1 Technology stack
| Area | Existing |
|---|---|
| Framework | Next.js 15 (App Router), React 19, TypeScript 5 |
| Styling | Tailwind CSS 4 (`@tailwindcss/postcss`), utility classes written inline, no component library |
| Font | **Poppins** 400/700 via `next/font/google` (an Ubuntu variable is defined but not used) |
| Icons | lucide-react, react-icons and Font Awesome (three icon sets) |
| State | Zustand (`registrationStore.ts`, 476 lines, holds the whole registration form) |
| Forms | React Hook Form + Zod |
| DB | PostgreSQL (Supabase-hosted, per README) through Prisma 6 |
| Auth | Own JWT in an `auth-token` cookie (7-day expiry) plus WhatsApp OTP; NextAuth is installed but not central |
| Files | AWS S3, uploads proxied through `/api/upload-document`, 4 MB limit with compression in the browser (`prepareUploadFile.ts`) |
| OCR / KYC | AWS Textract (Aadhaar, PAN), Surepass (PAN, DIN, DigiLocker) |
| Payments | Razorpay **Orders** + checkout + HMAC verification (no Payment Links) |
| WhatsApp | AiSensy (`lib/aisensy.ts`) and SmartPing |
| AI | Google Generative AI, OpenAI (objective generation) |
| Deploy | `.cpanel.yml` copies files to `public_html/aarambh`; code comments mention Vercel's 4.5 MB body limit |
| Tests | None |

### 1.2 Structure (relevant parts)
- `src/app/(public)/*`: marketing pages
- `src/app/register`: the 4-step registration wizard (1,623 lines in one page)
- `src/app/dashboard/*`: client dashboard
- `src/app/invite/[token]`: co-director invite flow
- `src/app/admin|sales|accounts/*`: staff areas with sidebars
- `src/app/api/*`: about 75 route handlers, one folder per action
- `src/components/registration/*`: Aadhaar, PAN, DIN and Address verification boxes, PersonForm, AddressCapitalForm, Review, Status
- `src/lib/*`: auth, OTP, AiSensy, pricing, Prisma, upload preparation, validations

### 1.3 Visual identity (to carry over)
| Token | Existing value | Used as |
|---|---|---|
| Brand primary | **`#4936A9`** (34 uses as hex, 30 as `bg-/text-/from-[#4936a9]`) | primary buttons, headers, gradients |
| Primary hover | `purple-900` / `blue-700` (mixed) | to be standardised |
| Action blue | `blue-600` / `blue-700`, focus ring `blue-500` | buttons and focus rings in the registration flow |
| Text | `gray-900` (headings), `gray-700`/`gray-600` (body), `gray-500` (hints) | |
| Surfaces | `white`, `gray-50`, `gray-100`; borders `gray-200`/`gray-300` | |
| Status | green-600/700 (success), red-600 + red-50/red-200 (error), amber for warnings | |
| Radius | `rounded-lg` most common, `rounded-xl`/`2xl` on cards, `rounded-full` on pills | |
| Shadow | `shadow`, `shadow-sm`, `shadow-lg` | |
| Inputs | `px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500` | |
| Primary button | `bg-[#4936a9] text-white px-6 py-3 rounded-lg font-semibold` | |
| Toast | fixed, bottom-left, `rounded-lg shadow-lg`, colour by type | |

> Note: the design canvas mock-ups used `#2D2480`, taken from the brochure and QR code. The new site will use the website's real `#4936A9` unless you say otherwise (question Q1).

### 1.4 Functionality relevant to the new workflow
| Existing piece | Reuse in the new site? |
|---|---|
| WhatsApp OTP login (`lib/otp.ts`, `OTPForm`) | **Rewrite the logic** (pattern is sound; add rate limits and hashed codes) |
| `prepareUploadFile.ts` (shrink images and PDFs under 4 MB in the browser) | **Port** (read, retype and test it; no copy-paste of files) |
| Textract Aadhaar/PAN extraction (`verify-aadhaar`, `extract-pan`) | **Port the logic** into one `ocr` service |
| Surepass PAN check | **Port** |
| Razorpay HMAC verification | **Port the pattern** for webhook signature checks |
| AiSensy send function | **Port** as a template-based `whatsapp` service |
| Prisma models (`PersonDetail`, `BasicCompanyDetailStep1`, …) | **Do not reuse**: a new, cleaner schema (section 5) |
| Registration wizard, Zustand store, verification boxes | **Do not reuse**: replaced by the single-upload flow |
| Admin/sales/accounts dashboards | **Do not reuse**: a new CS dashboard |
| Navbar/Footer/AppShell | **Visual reference only**: the new site has a slim mobile header |

### 1.5 Security issues in the existing site (not carried into the new one)
1. The hidden code in `init` and `tailwind.config.js` (section 0).
2. `middleware.ts` decodes the JWT **without checking its signature**, so a forged token passes the middleware. Route handlers that rely only on middleware are exposed.
3. Many APIs are public without login: `upload-document`, `save-person-documents`, `verify-aadhaar`, `extract-pan`, and others.
4. `view-s3-file` does not check who owns the file. Backend patch #5, prepared earlier, fixes this but is not applied.
5. A secret-looking comment sits in `.env.example`.

### 1.6 What the approved workflow needs, and gaps against the old site
The old site has none of the following: Zoho CRM webhooks, Razorpay Payment Links and QR codes, the locked/unlocked portal, a document checklist with partial saves, the single upload, the reminder engine, a CS role and dashboard, or an audit trail.

---

## 2. Proposed architecture

**One new Next.js application**, separate from the old site, with three areas: the client portal, the CS dashboard, and server endpoints (webhooks and cron). One codebase and one deployment keep it simple. The areas are separated by route groups and roles, not by extra services.

```
Zoho CRM ──webhooks──▶ ┌──────────────────────────────┐ ◀── Razorpay (links, optional webhook)
                       │  aarambh-onboard (Next.js)   │ ──▶ AiSensy (WhatsApp templates)
Client (mobile web) ──▶│  /(client)  /cs  /api/*      │ ──▶ AWS S3 (private) + Textract
CS team (desktop) ────▶│  services/ · domain rules    │ ──▶ Surepass (PAN check)
Cron (every 30 min) ──▶└──────────────┬───────────────┘ ──▶ Zoho CRM API (status sync-back)
                                      ▼
                              PostgreSQL (Prisma)
```

**Stack** (the same family as the old site, nothing new without a reason):
Next.js 15 App Router · TypeScript (strict) · Tailwind CSS 4 · Prisma 6 + PostgreSQL · Zod · React Hook Form · lucide-react (one icon set) · `jose` for verifying JWTs in middleware · AWS SDK v3 (S3, Textract) · Razorpay SDK · Vitest + Playwright for tests.
**Dropped:** Zustand (server state plus a few small hooks is enough), NextAuth, Font Awesome, react-icons, OpenAI. The Gemini SDK is kept only if automatic document-type detection is approved (Q6).

### 2.1 Project structure
```
aarambh-onboard/
├─ prisma/schema.prisma, migrations/, seed.ts
├─ src/
│  ├─ app/
│  │  ├─ (client)/            login, l/[token], app/{locked,confirming,details,documents,done}, invite/[token]
│  │  ├─ cs/                  login, page (queue), applications/[id], settings
│  │  └─ api/
│  │     ├─ auth/             otp/request, otp/verify, logout, cs/login
│  │     ├─ me/, application/, documents/, files/
│  │     ├─ crm/              deal-created, name-approved, name-rejected, payment-confirmed
│  │     ├─ webhooks/         razorpay, aisensy
│  │     ├─ cron/             doc-reminders
│  │     └─ cs/               applications, documents/[id]/review, reminders, zip
│  ├─ components/ui/          Button, Input, Select, Card, Badge, Toast, Sheet, ProgressBar, Stepper, Skeleton, EmptyState
│  ├─ components/client/      DocChecklist, UploadSheet, FileRow, LockedCard, PaymentSummary, PendingBanner, ...
│  ├─ components/cs/          Sidebar, QueueTable, KpiTiles, DocGrid, DocViewer, ReviewForm, ActivityTimeline
│  ├─ domain/                 stage machine, checklist rules, reminder cadence (pure, unit-tested)
│  ├─ services/               razorpay, whatsapp, s3, ocr, surepass, zoho, audit (one integration per file)
│  ├─ lib/                    prisma, auth (sign/verify), rate-limit, env (Zod-validated), errors, logger
│  ├─ middleware.ts           verifies the JWT signature; route-group guards
│  └─ styles/globals.css      design tokens (@theme)
├─ tests/ unit/, e2e/
├─ .github/workflows/ci.yml
└─ Dockerfile, README.md, .env.example (names only)
```
Location: `C:\dev\aarambh\aarambh-onboard`, its own Git repository. The old site's folder is not touched.

---

## 3. Page-by-page breakdown

### 3.1 Client portal (mobile-first, 360–430 px design width; still works on desktop)
| # | Route | Shown when | Content and states |
|---|---|---|---|
| C1 | `/login` | not signed in | Phone number, then "Send code on WhatsApp", then a 6-digit OTP. States: sending, wrong code (3 tries), expired, rate-limited, number not found ("contact your advisor") |
| C2 | `/l/[token]` | link from WhatsApp | Checks the token. Phone is pre-filled and the OTP is sent automatically. Expired link → "ask for a new link" |
| C3 | `/app` | signed in | **Router only**: sends the client to the right page for their stage (section 6) |
| C4 | `/app/locked` | stage ADVANCE_PENDING | Name-approved badge; fee summary (total, booking paid, 50% due); "Pay on Razorpay" plus "Show QR"; the six documents shown locked; "Already paid? It unlocks once our team confirms" |
| C5 | `/app/confirming` | Razorpay reports paid, sales not yet confirmed (**only if Q4 = yes**) | "Payment received, confirming" timeline; Refresh; the portal stays locked |
| C6 | `/app/details` | first visit after unlock | Approved name (read-only), company type and state (read-only from CRM), business activity, authorised capital, email; saves as you go; "Continue to documents" |
| C7 | `/app/documents` | unlocked | Checklist of six; **one "Upload documents" button** (multi-select: camera, gallery, files); type-confirm sheet; progress per file; partial-saved banner ("2 pending, we'll remind you"); error rows (blurry, too large, failed, returned by CS) with their own retry; OCR read-back for PAN/Aadhaar with "edit" |
| C8 | `/app/done` | all six uploaded | Success, "what happens next" timeline, reminders stopped; read-only view of uploaded files |
| C9 | `/invite/[token]` | co-director link (**if Q8 = yes**) | Same as C1/C7 but only items 1–5 for that person |
| C10 | global | | 404 page, session-expired page, error boundary with "try again" and advisor contact; offline banner during uploads |

### 3.2 CS dashboard (desktop-first, usable on a tablet)
| # | Route | Content |
|---|---|---|
| S1 | `/cs/login` | Email and password (bcrypt) with a WhatsApp/email OTP as second factor (Q12) |
| S2 | `/cs` | KPI tiles (Ready for review, Docs pending, Returned, Escalated, Portal locked); tabs and filters; search; "My clients"; table with progress bars, last reminder, status, assigned CS |
| S3 | `/cs/applications/[id]` | Header (company, client, stage, payments, portal status, Zoho link); one tab per person; grid of six documents with status and version; viewer (time-limited link), OCR data, Surepass result; **Verify / Reject with reason**; Pause / Resume / Send reminder now / Reissue link; download all as ZIP; assign CS; activity timeline (audit log) |
| S4 | `/cs/settings` (ADMIN only) | CS users (add, disable), reminder cadence and quiet hours, WhatsApp template names, read-only integration health (last webhook received, last cron run) |

Sales works only in Zoho, as approved. There are no sales screens in the new site.

---

## 4. UI/UX approach and design consistency

- **Design tokens** go in `globals.css` (`@theme`), taken from section 1.3: `--color-brand: #4936A9`, a darker hover shade, gray scale, success/warning/error and their soft backgrounds, radius `lg` (8 px) for controls and `xl`/`2xl` for cards, the existing shadows. One token set replaces the old mix of `[#4936a9]`, `blue-600` and `purple-900`.
- **Font:** Poppins 400/600/700 via `next/font` (adds 600 for labels). Base 16 px on mobile; inputs at least 16 px so iOS doesn't zoom.
- **Buttons:** Primary is solid brand colour (`#4936A9`, white text). Secondary has a brand outline. Destructive is red. Each has a disabled and a loading state. At least 48 px tall on mobile. Primary actions sit in a **sticky bottom bar** on mobile screens.
- **Forms:** the existing input style, with a visible label above every field, helper text and an inline error under it. Focus ring in the brand colour.
- **Feedback:** toasts in the old site's style, moved to bottom-centre on mobile. Inline banners for persistent states (pending, locked, returned). Skeletons while loading.
- **Accessibility:** WCAG AA contrast (the brand colour on white passes for text), real buttons and labels, `aria-live` for upload progress and toasts, keyboard support on CS pages, no information carried by colour alone (icons and text as well).
- **Copy:** plain English, short; amounts in ₹ with Indian digit grouping (₹1,00,000). Hindi is out of scope unless requested (Q14).
- The approved canvas screens are the layout reference. Brand colour, font and component styling come from the existing site.

---

## 5. Components, data model, APIs and integrations

### 5.1 Component reuse strategy
| Built new (styled like the old site) | Ported logic (rewritten and tested) | Not used |
|---|---|---|
| `ui/*` kit, DocChecklist, UploadSheet, FileRow, LockedCard, PaymentSummary, CS QueueTable, DocViewer, ActivityTimeline | `prepareUploadFile` (compression), Textract parsing for PAN/Aadhaar, Surepass call, AiSensy sender, Razorpay signature check, OTP generation/expiry | Registration wizard, Zustand store, the four verification boxes, old dashboards, Navbar/Footer |

### 5.2 Data model (Prisma, simplified)
```
StaffUser      id, name, email, passwordHash, role(CS|ADMIN), active, lastLoginAt
Client         id, name, phone (unique, E.164), email
Application    id, clientId, zohoDealId (unique), companyType, state, proposedNames[], approvedName,
               stage (enum, §6), portal(LOCKED|UNLOCKED), totalFee, assignedCsId,
               reminderStatus(ACTIVE|PAUSED|STOPPED|ESCALATED), nextReminderAt, reminderCount,
               details JSON (activity, capital, email), docsPending, docsCompletedAt, createdAt, updatedAt
Person         id, applicationId, index, role(APPLICANT|DIRECTOR|PARTNER), name, phone, inviteTokenHash?
DocumentItem   id, personId, type(PAN|AADHAAR|PHOTO|SIGNATURE|ADDRESS_PROOF|OFFICE_PROOF),
               status(PENDING|UPLOADED|VERIFIED|REJECTED), currentFileId, extracted JSON, rejectReason,
               reviewedById, reviewedAt      @@unique(personId, type)
DocumentFile   id, itemId, s3Key, mime, size, sha256, version, uploadedAt   (old versions kept)
PaymentRequest id, applicationId, stage(BOOKING|ADVANCE), amount, razorpayLinkId, shortUrl, qrUrl,
               status(SENT|PAID_ON_RAZORPAY|CONFIRMED|EXPIRED|CANCELLED), confirmedAt, confirmedBy
OtpCode        id, phone, codeHash, expiresAt, attempts, consumedAt
AccessLink     id, applicationId, tokenHash, purpose(LOGIN|INVITE), expiresAt, usedCount
ReminderLog    id, applicationId, sentAt, template, missingDocs[], status, providerMsgId
WebhookEvent   id, source(ZOHO|RAZORPAY|AISENSY), externalId (unique), payload JSON, processedAt, error
AuditLog       id, applicationId?, actor(type,id), action, data JSON, createdAt
```
Money is stored in paise (integers). Every change of stage, document status, payment or reminder writes to `AuditLog`.

### 5.3 API endpoints
| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/api/auth/otp/request` | public, rate-limited | Sends an OTP on WhatsApp (only to phones that have an application) |
| POST | `/api/auth/otp/verify` | public, rate-limited | Sets a signed httpOnly session cookie |
| POST | `/api/auth/cs/login` | public, rate-limited | Staff login |
| GET | `/api/me`, `/api/application` | client | Current stage, details, checklist, amounts due |
| PUT | `/api/application/details` | client, UNLOCKED only | Saves details (Zod-checked) |
| POST | `/api/documents/upload-url` | client, UNLOCKED only | Returns a **presigned S3 POST** for one file (type, size and key fixed by the server) |
| POST | `/api/documents/complete` | client, UNLOCKED only | Confirms the upload, runs OCR for PAN/Aadhaar, updates the item, recounts pending |
| POST | `/api/documents/classify` | client, UNLOCKED only | Guesses the document type (**only if Q6 = yes**) |
| GET | `/api/files/[id]/url` | owner or staff | Short-lived signed view link |
| POST | `/api/crm/deal-created` | Zoho (secret + IP list) | Creates the application and booking link; sends WhatsApp |
| POST | `/api/crm/name-approved` / `name-rejected` | Zoho | Approved: creates the client account (LOCKED), the 50% link and sends WhatsApp. Rejected: records it and asks for new names |
| POST | `/api/crm/payment-confirmed` | Zoho | BOOKING → NAME_APPLICATION; ADVANCE → **unlock** and send WhatsApp |
| POST | `/api/webhooks/razorpay` | Razorpay (signature) | Optional: marks PAID_ON_RAZORPAY and notifies sales. **Never unlocks** |
| POST | `/api/webhooks/aisensy` | AiSensy | Delivery status and STOP replies |
| GET | `/api/cron/doc-reminders` | cron (secret) | Reminder job |
| GET/POST | `/api/cs/*` | CS/ADMIN | Queue, detail, review, reminders, assign, reissue link, ZIP |

### 5.4 Integrations and what each needs from you
| Integration | Needed |
|---|---|
| Zoho CRM | New deal fields (Booking payment, Name status, Approved name, Proposed names, Total fee, Advance payment, Portal status, Docs pending); workflow rules calling the four webhooks; a Zoho self-client OAuth app (refresh token) so the site can update deals |
| Razorpay | API keys (test and live) for **Payment Links** (UPI QR comes with the link); webhook secret (if Q4 = yes) |
| AiSensy | Templates approved by Meta: `aarambh_pay_booking`, `aarambh_pay_advance`, `aarambh_portal_unlocked`, `aarambh_docs_pending`, `aarambh_doc_rejected`, `aarambh_docs_complete`, `aarambh_otp` (or the current OTP campaign) |
| AWS | New **private** S3 bucket (block public access, SSE, CORS for presigned POST), Textract permissions, IAM user or role limited to that bucket |
| Surepass | API key (PAN check) |

---

## 6. Workflow transitions, validation, error handling and edge cases

### 6.1 Application stage machine
| Stage | Entered by | Client sees | Next |
|---|---|---|---|
| BOOKING_PENDING | Zoho `deal-created` | (no portal yet) WhatsApp with ₹2,000 link + QR | BOOKING_CONFIRMED |
| BOOKING_CONFIRMED → NAME_APPLIED | Zoho `payment-confirmed(BOOKING)` | nothing (WhatsApp confirmation if Q10 = yes) | NAME_APPROVED / NAME_REJECTED |
| NAME_REJECTED | Zoho `name-rejected` | WhatsApp asking for new names (Q9) | NAME_APPLIED |
| NAME_APPROVED → ADVANCE_PENDING | Zoho `name-approved` | Account created; WhatsApp with 50% link + portal link; **locked page** | ADVANCE_CONFIRMED |
| ADVANCE_CONFIRMED → ONBOARDING (portal UNLOCKED) | Zoho `payment-confirmed(ADVANCE)` | "Unlocked" WhatsApp; details, then documents | DOCS_PARTIAL / DOCS_COMPLETE |
| DOCS_PARTIAL | upload with pending > 0 | pending banner; reminders ACTIVE | DOCS_COMPLETE |
| DOCS_COMPLETE | pending = 0 | success page; reminders STOPPED | IN_REVIEW |
| IN_REVIEW | CS opens it | | VERIFIED or back to DOCS_PARTIAL on any reject |
| VERIFIED → INCORPORATION → COMPLETED | CS actions | status timeline | — |
| CANCELLED | Zoho or ADMIN | "Contact your advisor" page | — |

Rules live in `domain/stage.ts` as one table of allowed transitions. Any other transition is refused, logged and returns 409.

### 6.2 Validation
- **Webhooks:** shared secret header, compared in constant time, plus an optional IP allow-list. The Zod schema checks every field. Idempotency comes from `WebhookEvent.externalId`, so a retried webhook does nothing twice. Amounts from Zoho are checked (> 0, ≤ total fee).
- **Uploads:** MIME and extension allow-list (JPG/PNG/PDF), size ≤ 10 MB direct to S3 (compression is still applied for speed), magic-byte check on `complete`, image dimension sanity check, one file per item per version. Server-side check that the portal is UNLOCKED and the item belongs to this client.
- **Details form:** Zod on client and server; capital is a positive integer in rupees; email format.

### 6.3 Errors (what the user sees)
- Network failure during an upload: the file stays in the list with **Retry**; finished files are never re-sent.
- OCR fails or is unsure: the document is still saved; marked "couldn't read automatically" for CS to check; the client can type the PAN/Aadhaar number.
- Payment link expired: the locked page shows "Get a new link", which alerts sales; or an automatic reissue (Q5).
- WhatsApp send fails: retried 3 times with back-off, logged, then shown in the CS timeline as "message failed".
- Zoho sync-back fails: queued and retried; never blocks the client.
- Every unexpected error: a friendly message with an error reference, logged with the same reference.

### 6.4 Edge cases covered
Client opens the link before the account exists · two deals with the same phone (several applications per client; the latest active one is chosen, with a switcher) · Zoho marks paid twice (idempotent) · payment confirmed while the client is on the locked page (the page polls every 30 s and on focus) · upload in two tabs at once (unique key per item and version; last write wins and the old version is kept) · CS rejects while the client is uploading the same item · reminder due at the moment the last document arrives (the job re-reads the checklist before sending) · client replies STOP · phone number changed in Zoho · deal cancelled after payment (portal shows cancelled; files kept per retention policy) · co-director never opens the link (they appear in the pending list and in reminders to the applicant, Q8).

---

## 7. Authentication, authorisation and security

- **Client login:** WhatsApp OTP (6 digits, stored hashed, 10-minute expiry, 5 tries, 3 sends per 15 minutes per phone and per IP). Magic links: single-purpose token (stored hashed, 14-day expiry) that pre-fills the phone and still needs the OTP.
- **Staff login:** email and password (bcrypt), lockout after repeated failures; second factor per Q12.
- **Sessions:** JWT signed HS256 with `jose`, in an httpOnly, Secure, SameSite=Lax cookie. Clients 7 days, staff 12 hours. **The middleware checks the signature**, and every route handler checks the role and ownership again.
- **Authorisation:** clients reach only their own application, people and files. CS sees all applications (or only assigned ones, Q13). ADMIN can also manage users and settings. Portal lock is enforced **on the server** for every document and details endpoint, not just hidden in the UI.
- **Files:** private bucket, keys `applications/{id}/{person}/{type}/v{n}-{uuid}.{ext}`, view links valid 5 minutes, ZIP built server-side and streamed.
- **Data protection (DPDP Act):** Aadhaar number masked in the UI (last 4 digits); full numbers encrypted at rest (application-level encryption key from env); consent line on first login; retention period to be decided (Q15); audit log of who viewed or downloaded what.
- **Secrets:** env vars only, checked with Zod at start-up; nothing secret in `.env.example`.
- **Headers and app hardening:** CSP, HSTS, X-Frame-Options DENY, Referrer-Policy; CSRF covered by SameSite cookie plus an origin check on state-changing requests; rate limiting on auth and webhook routes.
- **Supply chain** (given section 0): lockfile committed; `npm ci` only; `npm audit` and dependency review in CI; a CI check that fails on very long lines or more than 50 consecutive spaces in any `*.js|ts|mjs|cjs|json` config file or package script; no `postinstall`/`pre*` scripts allowed except Prisma generate.

---

## 8. Testing strategy
| Level | Tool | Covers |
|---|---|---|
| Unit | Vitest | stage machine, checklist and pending count, reminder cadence and quiet hours, amount maths, OCR parsers, Zod schemas |
| Integration | Vitest + test Postgres (Docker) | every webhook (good, bad signature, duplicate, wrong stage), upload complete, review, reminder job |
| E2E | Playwright on Pixel 7 / iPhone 14 viewports and desktop for CS | Part A happy path, locked page, unlock, partial upload then reminder then completion, errors, CS verify and reject |
| Contract | recorded sample payloads | Zoho, Razorpay, AiSensy |
| Manual UAT | staging + Razorpay test mode + a test WhatsApp number | sales team runs 5 real-looking deals end to end |
| Non-functional | Lighthouse (mobile ≥ 90 performance and accessibility), basic load test of uploads (50 concurrent) | |

Every phase ends with its tests passing in CI and a short demo on staging.

## 9. Deployment
- **Environments:** local → **staging** (`staging-…` subdomain, Razorpay test mode, AiSensy sandbox numbers) → production.
- **Hosting (proposed):** Docker container on the existing AWS EC2 behind Nginx with TLS, PostgreSQL on RDS (or a new database on the current server, Q2), new private S3 bucket. Presigned uploads avoid request-size limits, so no Vercel dependency.
- **Cron:** system crontab on the server calls `/api/cron/doc-reminders` every 30 minutes with a secret.
- **CI/CD:** GitHub Actions running lint, typecheck, unit and integration tests, build, the supply-chain checks above, then deploy to staging; production on manual approval. Prisma migrations run as a separate deploy step.
- **Monitoring:** structured logs with request ids; health endpoint; alert on webhook failures, cron not running, WhatsApp failure rate; daily DB backups with 7-day point-in-time recovery.
- **Launch:** new deals only. Applications already in progress stay on the old site (Q3).

---

## 10. Implementation phases
| Phase | Deliverables | Depends on | Done when |
|---|---|---|---|
| **P0 Security and decisions** | Section 0 actions done; answers to section 11 questions | — | secrets rotated, questions answered |
| **P1 Foundation** (M) | New repo; tokens and `ui/` kit matching the old site; Prisma schema and migrations; env validation; client OTP login; staff login; middleware; audit log; CI; staging deployed | P0 | log in as client and staff on staging; CI green |
| **P2 Part A: payments and access** (L) | Zoho webhooks (deal-created, name-approved/rejected, payment-confirmed); Razorpay Payment Links + QR; WhatsApp templates (booking, advance, unlocked); locked page; unlock; optional Razorpay webhook and "confirming" page | P1; Zoho fields and rules; Razorpay test keys; templates submitted to Meta | a test deal goes from created to unlocked on staging using only Zoho actions |
| **P3 Part B: details and documents** (L) | Details page; checklist; single upload with presigned S3; compression; type confirm (manual, or AI if Q6); OCR + Surepass; partial, error and returned states; done page; co-director invite (if Q8) | P2 | all document states in the canvas reproduced on a phone |
| **P4 Reminders** (M) | Cron job, cadence, quiet hours, STOP handling, escalation, ReminderLog, AiSensy delivery webhook | P3; templates approved | reminders send, stop on completion and resume on reject in tests and on staging |
| **P5 CS dashboard** (M) | Queue, filters, KPIs; application detail; viewer; verify/reject; pause/resume/send now/reissue link; ZIP; assign; settings | P3 (can start in parallel with P4) | CS team completes a review on staging |
| **P6 CRM sync-back and hardening** (M) | Zoho deal updates on each event; retry queue; security headers; rate limits; Lighthouse and accessibility fixes; load test; runbook | P2–P5 | UAT sign-off by sales and CS |
| **P7 Launch** (S) | Production infrastructure, live keys, DNS, monitoring; pilot with a few deals, then all new deals | P6 | first live deals complete Part A and Part B |

Sizes are relative (S, M, L). Calendar dates are best agreed after the questions below are answered and team availability is known.

---

## 11. Assumptions, open questions and risks

### Assumptions (in use unless you say otherwise)
- A1. The new site serves **new Zoho deals only**; the old site keeps running for current clients.
- A2. Sales confirms payments only in Zoho; nothing else unlocks the portal (as approved).
- A3. The six documents are PAN, Aadhaar, photo, signature, personal address proof and office address proof (with NOC if rented), as on the canvas.
- A4. Sales enters the proposed names in Zoho when creating the deal (name filing comes before portal access).
- A5. Reminder cadence is day 1, 2, 4 and 7, quiet hours 9 pm–9 am IST, then escalation to CS.
- A6. English only.

### Questions that need your answer
| # | Question |
|---|---|
| Q1 | Brand colour: use the website's `#4936A9` (recommended) or the brochure/QR `#2D2480`? |
| Q2 | **Database:** a new, separate database for the new site (recommended, cleaner and independent), or the same database as the old site? Where: RDS or the current host? |
| Q3 | Are any clients now on the old site moved across, or only new deals (A1)? |
| Q4 | Turn on the Razorpay webhook so clients see "payment received, confirming"? (It never unlocks by itself.) |
| Q5 | Is the ₹2,000 adjusted against the total fee? Is "50%" half of the total, or half of the balance after ₹2,000? Where does the total fee come from (a Zoho field)? |
| Q6 | Automatic document-type detection with AI (Gemini) in the first release, or manual type selection first? |
| Q7 | Payment-link expiry, and should expired links reissue automatically? |
| Q8 | Co-directors: a separate link each for items 1–5, or the applicant uploads everyone's documents? |
| Q9 | Name rejected: who collects new names (sales by phone, or a form for the client)? How many attempts? |
| Q10 | Send a WhatsApp after the ₹2,000 is confirmed ("name application filed")? It needs one more template. |
| Q11 | Automatic WhatsApp reminders for **unpaid** booking or 50% amounts, or sales follows up by hand? |
| Q12 | Staff second factor: WhatsApp OTP, email OTP, or password only for now? |
| Q13 | Can every CS user see every application, or only the ones assigned to them? |
| Q14 | Any Hindi screens or messages needed? |
| Q15 | How long to keep documents after incorporation or cancellation (DPDP retention)? |
| Q16 | Domain for the new site (e.g. `onboard.taxlegit.com` or a path on `aarambh.taxlegit.com`)? |
| Q17 | Should the mobile app later use this new site's APIs instead of the old ones? (It affects API design now, not scope.) |
| Q18 | Who owns Zoho configuration (fields, rules, OAuth app): your team, or should I write the exact setup steps for them? |

### Risks
| Risk | Effect | Mitigation |
|---|---|---|
| Hidden code in the old project | stolen credentials, compromised servers | Section 0 first; new repo from scratch; CI checks |
| Meta template approval takes time | Part A can't go live | submit templates in P1, not P2 |
| Sales forgets to update Zoho | client stuck on the locked page | optional Razorpay "paid but not confirmed" alert to sales (Q4); CS dashboard tile for "paid, not confirmed" |
| Zoho webhooks unreliable or retried | duplicate links or messages | idempotency table; manual "re-sync" button for ADMIN |
| OCR accuracy on poor photos | wrong data | data always editable; CS verifies; OCR never blocks saving |
| Large or odd files from phones (HEIC, multi-page PDFs) | upload failures | convert HEIC in the browser; PDF page limit; clear error messages |
| WhatsApp opt-outs or blocks | reminders not delivered | AiSensy delivery webhook; SMS/email fallback can be added later |
| Two websites running at once | confusion for CS | clear cut-over rule (A1); CS dashboard shows only new-site clients |

---

**Next step:** review this plan, answer the questions in section 11 (Q2, Q5, Q8 and Q16 affect the design most) and confirm section 0 is under way. Implementation starts only after your explicit approval.

---

## 12. Decisions log (10 Dec 2026) and what was built

| # | Decision (from review) | Built as |
|---|---|---|
| Q1 | Use the website's brand colour | `#4936A9`, Poppins, the old site's gray scale and radii (`src/app/globals.css`) |
| Q2 | New database on Supabase for now, AWS later | Supabase Postgres via `DATABASE_URL` (pooler) + `DIRECT_URL`; moving to RDS needs no code changes |
| Q3 | Test on a new URL first, same domain later; existing data handled separately | Standalone app; no data import |
| Q4 | Razorpay webhook on | `payment_link.paid` confirms automatically, moves the workflow on **and updates Zoho**. QR/bank payments are recorded by hand (CS dashboard or Zoho webhook). *Updated in §13: also the return page and the cron check confirm payments; CS-recorded payments are written to Zoho too.* |
| Q5 | Total fee from CRM; ₹2,000 booking; 50% of **total** next; the rest last (₹15,000 → 2,000 + 7,500 + 5,500) | `src/domain/fees.ts`, tested |
| Q6 | Decide later | Built in: one ChatGPT vision call per file detects the type; the client confirms or changes it |
| Q7 | Expired links reissue automatically and re-send on WhatsApp when the client opens the page | `ensureActivePayment()`. *Changed in §13: WhatsApp carries a link that never expires, so nothing needs re-sending.* |
| Q8 | One login and password per application | The applicant uploads documents for every director; documents are grouped per director |
| Q9 | Name rejected: CS marks it → client WhatsApp → client suggests names → CS dashboard → re-apply | `src/services/names.ts` + client form + CS actions |
| Q10 | Send a receipt of the ₹2,000 | WhatsApp with a signed, printable receipt link (also for later payments) |
| Q11 | 3 daily follow-ups for the ₹2,000, then sales/CS calls | Cron job; after the 3rd, a "call needed" flag in the CS queue |
| Q12 | Staff: password | Email + bcrypt password, lockout after 5 failed attempts |
| Q13 | All CS see all applications | Yes; "My clients" filter available |
| Q14 | No Hindi | English only |
| Q15 | Retention period and disclaimer to be added later | Privacy note on the account page; Aadhaar stored masked |
| Q16 | Same domain later | `APP_URL` setting |
| Q17 | No separate mobile app; responsive website | Mobile-first client screens; CS dashboard works on desktop and tablet |
| Q18 | Zoho later | Webhooks and write-back built but optional; until then CS creates applications in the dashboard |
| New | OCR/KYC via ChatGPT to save cost | OpenAI vision (`gpt-4o-mini` default) replaces Textract and Surepass; it reads type, name, PAN, DOB, address and bill date; PAN format checked; Aadhaar masked; CS verifies everything |

**Changes from the plan, with reasons**
- **Drizzle ORM instead of Prisma.** Prisma's generator downloads engine binaries from its own server, which was blocked on both build machines. Drizzle is plain TypeScript with the same Supabase/RDS support, and its migrations are plain SQL.
- **Folder name `aarambh-revamp`** (hyphen): npm and some build tools break on paths with spaces.
- **Poppins served from npm** (`@fontsource/poppins`) instead of Google Fonts at build time, so builds don't depend on an outside font server.

**Validation done:** 20 automated tests (rules, plus the full workflow on a real Postgres engine), strict typecheck, production build, integrity check, and an HTTP smoke test of every page and API against a running build. `npm audit`: no high or critical issues.

---

## 13. Current state (14 Dec 2026)

### 13.1 Built since section 12
| Area | What | Where |
|---|---|---|
| WhatsApp provider | **SmartPing (RML Connect)** replaces AiSensy. Approved templates; `SMARTPING_AUTH_KEY`, `SMARTPING_LANG` | `src/services/whatsapp.ts` |
| Payment links (changes Q7) | WhatsApp carries a signed link `APP_URL/pay/<token>` that never goes dead: "already paid", or a redirect to the current Razorpay link, making a new one if it expired. The automatic "new link" WhatsApp was dropped because the old message keeps working | `src/app/pay/[token]`, `payUrl()` |
| Payment confirmation (extends Q4) | Webhook (`paid`, `expired`, `cancelled`), the Razorpay return page `/pay/return` (signature checked, status read from Razorpay) and the 30-minute cron check all go through one function; confirming is one database transaction, safe to repeat | `syncPaymentLink()`, `confirmPayment()` |
| Payment problems | Paid twice or wrong amount → "Payment needs attention" banner for CS; never applied twice | `applications.payment_alert` |
| File storage | MinIO locally (docker compose), AWS S3 in production, settings only; IAM role supported | `src/services/s3.ts`, `docker-compose.yml` |
| Zoho write-back (P6) | Every stage change, every confirmed payment (Razorpay **and** CS-recorded; not ones Zoho itself reported) and the documents-pending count are written to the deal. Updates go through an **outbox** saved with the change, sent at once, retried by the cron with back-off, newest value wins | `src/services/zoho.ts`, table `crm_outbox` |
| Zoho webhooks | Accept JSON, form data or URL parameters; secret in a header or `?secret=`; Zoho-style numbers and phones; bad bodies get a readable 400 and are kept for Settings | `src/app/api/integrations/zoho/*` |
| WhatsApp delivery reports and STOP (P4) | `POST /api/webhooks/whatsapp`: sent/delivered/read/failed per message; STOP pauses automatic reminders and flags "please call"; START opts back in; other replies appear in the application's activity | `src/services/whatsapp-inbound.ts`, `src/domain/whatsapp-events.ts` |
| CS settings (S4) | Admin page: health of Zoho, WhatsApp, Razorpay, storage, OpenAI and the cron job (last run); Zoho fields check, test WhatsApp message, retry Zoho updates; template list; reminder cadence; recent messages; recent webhook problems | `/cs/settings` |
| Monitoring (part of §9) | Each cron run is recorded; Settings warns when it hasn't run for 75 minutes | `audit_logs` action `cron.run` |
| Scripts | `db:migrate`, `create-admin` and `storage:init` read `.env` themselves | `scripts/load-env.mts` |
| Tests | 54 automated tests: rules, full workflow, payments (webhook, return page, reconciliation, double payment, concurrency), Zoho outbox and webhooks, WhatsApp reports and STOP | `tests/` |

Database migrations added: `0001_payment_safety`, `0002_crm_outbox_whatsapp_status`.

### 13.2 Still open
| Item | Why it isn't done | Owner |
|---|---|---|
| Section 0 security actions (rotate secrets, clean the old repo) | Outside this codebase | Dev lead |
| Q15 retention period and disclaimer | Decision pending | Business |
| SmartPing callback format | Built to read Meta's format and common flat formats. Confirm with one real callback: if Settings shows "No delivery report or reply recognised", the stored body shows the real shape | Dev, during the first live test |
| Staging environment, deploy step in CI, alerting (e-mail/Slack when the cron or webhooks fail) | Needs the hosting decision (EC2/Docker) and accounts | Dev + ops |
| Playwright end-to-end tests, Lighthouse, upload load test (§8) | Need a running staging site with test accounts | Dev, after staging |
| Editing reminder cadence and template names from the dashboard | Shown read-only in Settings; changed in code / `.env`. Only worth building if it changes often | Optional |
| Zoho "name approved / rejected" webhooks | Not needed: per Q9 CS handles names in the dashboard, and the stage is written back to Zoho | — |

### 13.3 Connecting Zoho: order of steps
1. Run `npm run db:migrate` (applies 0001 and 0002).
2. Create the Deals fields (README → Zoho CRM → 1) and the Self Client refresh token (→ 2). Fill `ZOHO_*` in `.env`, restart.
3. CS dashboard → Settings → **Test Zoho connection** with a real deal id: every line should be ✓.
4. Add the two workflow webhooks (README → Zoho CRM → 3) with `ZOHO_WEBHOOK_SECRET`.
5. Create a test deal with your own mobile number. Expected: the application appears in the queue, the booking WhatsApp arrives, and the deal's `Aarambh_Stage` shows "Booking payment pending".
6. Pay with Razorpay test UPI `success@razorpay` (or mark the payment field Paid in Zoho). Expected: stage "Name application to file" in the portal and in Zoho, `Booking_Payment = Paid`, receipt on WhatsApp.
7. If something doesn't arrive: Settings → Recent webhook problems / Updates Zoho refused.

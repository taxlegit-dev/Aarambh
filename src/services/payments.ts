import "server-only";
import { and, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/db";
import { applications, paymentRequests, type Application, type Client, type PaymentKind, type PaymentRequest, type Stage } from "@/db/schema";
import { amountFor } from "@/domain/fees";
import { nextDocReminderAt } from "@/domain/reminders";
import { createAccessLink } from "@/lib/auth";
import { safeEqual, signValue } from "@/lib/crypto";
import { devToolsEnabled, env } from "@/lib/env";
import { AppError, notFound } from "@/lib/errors";
import { formatINR } from "@/lib/money";
import { audit, type Actor, SYSTEM } from "./audit";
import { changeStage, feeSplitFor, getApplicationWithClient } from "./applications";
import { cancelPaymentLink, createPaymentLink, fetchPaymentLink, razorpayConfigured, verifyCallbackSignature, type LinkState } from "./razorpay";
import { sendWhatsApp } from "./whatsapp";
import { flushZohoOutbox, queueZohoUpdate, zohoFields } from "./zoho";

export const PAYMENT_LABEL: Record<PaymentKind, string> = {
  BOOKING: "Booking amount",
  ADVANCE: "50% of the fee",
  FINAL: "Balance fee",
};

// A link that expires within this window is treated as expired, so the client never opens a dead link.
const EXPIRY_GRACE_MS = 15 * 60 * 1000;
// A request row whose Razorpay link is still being created (another request got there first).
const IN_PROGRESS_MS = 60 * 1000;

/** Stages in which each payment may be asked for. A link is never created outside them. */
export const PAYABLE_STAGES: Record<PaymentKind, Stage[]> = {
  BOOKING: ["BOOKING_PENDING"],
  ADVANCE: ["ADVANCE_PENDING"],
  FINAL: ["ONBOARDING", "DOCS_COMPLETE", "VERIFIED", "COMPLETED"],
};

export function receiptUrl(paymentId: string): string {
  return `${env().APP_URL}/receipt/${paymentId}?s=${signValue(paymentId)}`;
}

// ---------------------------------------------------------------------------------------------
// Evergreen pay link: the URL sent on WhatsApp. It never goes stale: opening it shows "already
// paid", or redirects to the current Razorpay link, creating a fresh one if the old one expired.
// Format: <applicationId: 32 hex><kind: b|a|f><signature: 24 hex>
// ---------------------------------------------------------------------------------------------
const KIND_CODE: Record<PaymentKind, string> = { BOOKING: "b", ADVANCE: "a", FINAL: "f" };
const CODE_KIND: Record<string, PaymentKind> = { b: "BOOKING", a: "ADVANCE", f: "FINAL" };
const paySig = (applicationId: string, kind: PaymentKind) => signValue(`pay:${applicationId}:${kind}`).slice(0, 24);

export function payUrl(applicationId: string, kind: PaymentKind): string {
  return `${env().APP_URL}/pay/${applicationId}${KIND_CODE[kind]}${paySig(applicationId, kind)}`;
}

export function parsePayToken(token: string): { applicationId: string; kind: PaymentKind } | null {
  const m = /^([0-9a-f]{32})([baf])([0-9a-f]{24})$/.exec(token);
  if (!m) return null;
  const [, applicationId, code, sig] = m as unknown as [string, string, string, string];
  const kind = CODE_KIND[code]!;
  return safeEqual(paySig(applicationId, kind), sig) ? { applicationId, kind } : null;
}

// ---------------------------------------------------------------------------------------------
// Creating links
// ---------------------------------------------------------------------------------------------
function isUsable(p: PaymentRequest, now = Date.now()): boolean {
  return p.status === "CREATED" && Boolean(p.shortUrl) && (!p.expiresAt || p.expiresAt.getTime() > now + EXPIRY_GRACE_MS);
}

async function latestOfKind(applicationId: string, kind: PaymentKind, exec: DbOrTx = getDb()): Promise<PaymentRequest[]> {
  return exec
    .select()
    .from(paymentRequests)
    .where(and(eq(paymentRequests.applicationId, applicationId), eq(paymentRequests.kind, kind)))
    .orderBy(desc(paymentRequests.createdAt));
}

/**
 * Creates the request row and a payment link (Razorpay, or a local test page when DEV_TOOLS=1).
 * Returns null when another request is creating one at the same moment (one open link per payment).
 */
async function createRequest(app: Application, client: Client, kind: PaymentKind): Promise<PaymentRequest | null> {
  const db = getDb();
  const amount = amountFor(kind, feeSplitFor(app));
  if (amount <= 0) throw new AppError("Nothing is due for this payment.", 409, "NOTHING_DUE");
  const [row] = await db.insert(paymentRequests).values({ applicationId: app.id, kind, amount }).onConflictDoNothing().returning();
  if (!row) return null;

  let link: { id: string | null; shortUrl: string; expiresAt: Date };
  if (razorpayConfigured()) {
    try {
      link = await createPaymentLink({
        referenceId: row.id,
        amountPaise: amount,
        description: `${PAYMENT_LABEL[kind]} – ${app.approvedName ?? app.proposedNames[0] ?? "Company registration"} (${app.ref})`,
        customer: { name: client.name, phone: client.phone, email: client.email },
        notes: { applicationId: app.id, ref: app.ref, kind },
        callbackUrl: `${env().APP_URL}/pay/return`,
      });
    } catch (e) {
      await db.update(paymentRequests).set({ status: "CANCELLED" }).where(eq(paymentRequests.id, row.id));
      await audit(app.id, SYSTEM, "payment.link_failed", { kind, error: e instanceof Error ? e.message : String(e) });
      throw new AppError("We couldn't create the payment link. Please try again in a minute.", 502, "PAYMENT_LINK_FAILED");
    }
  } else if (devToolsEnabled()) {
    link = { id: null, shortUrl: `${env().APP_URL}/dev/pay/${row.id}`, expiresAt: new Date(Date.now() + env().PAYMENT_LINK_EXPIRY_DAYS * 86400000) };
  } else {
    await db.update(paymentRequests).set({ status: "CANCELLED" }).where(eq(paymentRequests.id, row.id));
    throw new AppError("Online payment isn't set up yet. Please pay by UPI QR and share the reference with your advisor.", 503, "PAYMENTS_NOT_CONFIGURED");
  }

  const [updated] = await db
    .update(paymentRequests)
    .set({ razorpayLinkId: link.id, shortUrl: link.shortUrl, expiresAt: link.expiresAt })
    .where(eq(paymentRequests.id, row.id))
    .returning();
  await audit(app.id, SYSTEM, "payment.link_created", { kind, amount, paymentId: row.id });
  return updated!;
}

export type ActivePayment = { request: PaymentRequest; reissued: boolean } | { paid: PaymentRequest };

/** Returns a payment link the client can use right now, replacing an expired one. Safe under concurrency. */
export async function ensureActivePayment(applicationId: string, kind: PaymentKind): Promise<ActivePayment> {
  const db = getDb();
  const { app, client } = await getApplicationWithClient(applicationId);
  for (let attempt = 0; attempt < 3; attempt++) {
    const rows = await latestOfKind(applicationId, kind);
    const paid = rows.find((r) => r.status === "PAID");
    if (paid) return { paid };
    const usable = rows.find((r) => isUsable(r));
    if (usable) return { request: usable, reissued: false };

    const open = rows.find((r) => r.status === "CREATED");
    if (open && !open.shortUrl && Date.now() - open.createdAt.getTime() < IN_PROGRESS_MS) {
      await new Promise((r) => setTimeout(r, 1000)); // another request is creating the link
      continue;
    }
    if (open) {
      await db.update(paymentRequests).set({ status: "EXPIRED" }).where(and(eq(paymentRequests.id, open.id), eq(paymentRequests.status, "CREATED")));
      if (open.razorpayLinkId) await cancelPaymentLink(open.razorpayLinkId);
    }
    const request = await createRequest(app, client, kind);
    if (request) {
      if (open) await audit(applicationId, SYSTEM, "payment.link_reissued", { kind, paymentId: request.id });
      return { request, reissued: Boolean(open) };
    }
    // Lost the race to another request: read again.
  }
  throw new AppError("The payment link is being prepared. Please try again in a moment.", 409, "LINK_IN_PROGRESS");
}

// ---------------------------------------------------------------------------------------------
// Messages that ask for a payment
// ---------------------------------------------------------------------------------------------

/** First message after a deal is created: the ₹2,000 payment link. */
export async function sendBookingRequest(applicationId: string): Promise<void> {
  const { app, client } = await getApplicationWithClient(applicationId);
  // Fallback when no link can be made: the portal shows the UPI QR instead.
  let payLink: string | null = null;
  try {
    const active = await ensureActivePayment(applicationId, "BOOKING"); // created now so the first tap is instant
    if ("paid" in active) return;
    payLink = payUrl(app.id, "BOOKING");
  } catch (e) {
    await audit(app.id, SYSTEM, "payment.link_failed", { kind: "BOOKING", error: e instanceof Error ? e.message : String(e) });
  }
  await sendWhatsApp({
    template: "bookingRequest",
    phone: client.phone,
    userName: client.name,
    params: [client.name, app.proposedNames[0] ?? "your company", formatINR(feeSplitFor(app).booking), payLink ?? (await createAccessLink(app.id))],
    applicationId,
  });
}

/** CS action: ask for the balance fee. */
export async function requestFinalPayment(applicationId: string, actor: Actor): Promise<void> {
  const { app, client } = await getApplicationWithClient(applicationId);
  if (!PAYABLE_STAGES.FINAL.includes(app.stage)) {
    throw new AppError("The balance can be requested after the 50% payment.", 409, "WRONG_STAGE");
  }
  const active = await ensureActivePayment(applicationId, "FINAL");
  if ("paid" in active) throw new AppError("The balance fee is already paid.", 409, "ALREADY_PAID");
  await sendWhatsApp({
    template: "finalRequest",
    phone: client.phone,
    userName: client.name,
    params: [client.name, formatINR(active.request.amount), payUrl(app.id, "FINAL")],
    applicationId,
  });
  await audit(applicationId, actor, "payment.final_requested", { paymentId: active.request.id });
}

/** CS action: send the payment link again (creates a fresh Razorpay link if it expired). */
export async function resendPaymentLink(applicationId: string, kind: PaymentKind, actor: Actor): Promise<void> {
  const { app, client } = await getApplicationWithClient(applicationId);
  const active = await ensureActivePayment(applicationId, kind);
  if ("paid" in active) throw new AppError("This payment is already received.", 409, "ALREADY_PAID");
  await sendWhatsApp({
    template: "paymentLink",
    phone: client.phone,
    userName: client.name,
    params: [client.name, formatINR(active.request.amount), PAYMENT_LABEL[kind], payUrl(app.id, kind)],
    applicationId,
  });
  await audit(applicationId, actor, "payment.link_resent", { kind, paymentId: active.request.id });
}

// ---------------------------------------------------------------------------------------------
// Confirming a payment
// ---------------------------------------------------------------------------------------------
export type ConfirmInput = {
  applicationId: string;
  kind: PaymentKind;
  method: "RAZORPAY_LINK" | "MANUAL";
  actor: Actor;
  paymentRequestId?: string; // known for Razorpay payments
  razorpayPaymentId?: string;
  manualReference?: string; // UTR / UPI ref for QR payments
};

export type ConfirmResult = { alreadyPaid: boolean; duplicate: boolean; payment: PaymentRequest };

type Next = "bookingReceipt" | "portalUnlocked" | "paymentReceipt";

/**
 * Records a payment and moves the workflow on, in ONE transaction: the payment, the stage change
 * and closing other open links either all happen or none do, so a crash can never leave a paid
 * client stuck. Messages, Zoho and Razorpay cancellations run after the commit.
 *  - BOOKING → name application can start; receipt sent; booking follow-ups stop
 *  - ADVANCE → portal unlocks; "portal unlocked" WhatsApp; document reminders start
 *  - FINAL   → receipt sent
 * Safe to call any number of times (webhook retries, return page, reconciliation, CS).
 * A second, different payment for something already paid is flagged for a refund.
 */
export async function confirmPayment(input: ConfirmInput): Promise<ConfirmResult> {
  const db = getDb();
  const { client } = await getApplicationWithClient(input.applicationId); // read before the transaction
  const now = new Date();

  const out = await db.transaction(async (tx) => {
    // The same Razorpay payment seen again (webhook + return page + reconciliation): nothing to do.
    if (input.razorpayPaymentId) {
      const [seen] = await tx.select().from(paymentRequests).where(eq(paymentRequests.razorpayPaymentId, input.razorpayPaymentId)).limit(1);
      if (seen) return { result: "already" as const, payment: seen };
    }
    const [app] = await tx.select().from(applications).where(eq(applications.id, input.applicationId)).limit(1);
    if (!app) throw notFound("Application not found");
    const rows = await latestOfKind(app.id, input.kind, tx);

    const alreadyPaid = rows.find((r) => r.status === "PAID");
    if (alreadyPaid) {
      if (!input.razorpayPaymentId) return { result: "already" as const, payment: alreadyPaid };
      // Money arrived a second time. Keep the payment id on the request it came through, so it is
      // flagged once only, and ask CS to refund it.
      const via = rows.find((r) => r.id === input.paymentRequestId && r.id !== alreadyPaid.id) ?? (alreadyPaid.razorpayPaymentId ? undefined : alreadyPaid);
      if (via) await tx.update(paymentRequests).set({ razorpayPaymentId: input.razorpayPaymentId, ...(via.status === "PAID" ? {} : { paidAt: now }) }).where(eq(paymentRequests.id, via.id));
      const amount = via?.amount ?? alreadyPaid.amount;
      const alert = `${PAYMENT_LABEL[input.kind]} was paid twice (second payment: Razorpay ${input.razorpayPaymentId}, ${formatINR(amount)}). Refund it from the Razorpay dashboard.`;
      await tx.update(applications).set({ paymentAlert: alert, needsCall: true }).where(eq(applications.id, app.id));
      await audit(app.id, input.actor, "payment.duplicate_refund_needed", { kind: input.kind, razorpayPaymentId: input.razorpayPaymentId, amount, firstPaymentId: alreadyPaid.id }, tx);
      return { result: "duplicate" as const, payment: alreadyPaid };
    }

    // Prefer the exact request (Razorpay), else the newest open one, else create a manual record.
    let target = input.paymentRequestId ? rows.find((r) => r.id === input.paymentRequestId) : (rows.find((r) => r.status === "CREATED") ?? rows[0]);
    if (input.paymentRequestId && !target) throw new AppError("Payment request doesn't match this payment.", 409, "PAYMENT_MISMATCH");
    if (!target) {
      const amount = amountFor(input.kind, feeSplitFor(app));
      target = (await tx.insert(paymentRequests).values({ applicationId: app.id, kind: input.kind, amount, status: "EXPIRED" }).returning())[0]!;
    }

    const [paid] = await tx
      .update(paymentRequests)
      .set({
        status: "PAID",
        method: input.method,
        paidAt: now,
        razorpayPaymentId: input.razorpayPaymentId ?? null,
        manualReference: input.manualReference ?? null,
        confirmedById: input.actor.type === "STAFF" ? input.actor.id : null,
      })
      .where(and(eq(paymentRequests.id, target.id), ne(paymentRequests.status, "PAID")))
      .returning();
    if (!paid) return { result: "already" as const, payment: target };

    // Close every other open link so the client can't pay twice.
    const others = rows.filter((r) => r.id !== paid.id && r.status === "CREATED");
    if (others.length) await tx.update(paymentRequests).set({ status: "CANCELLED" }).where(inArray(paymentRequests.id, others.map((o) => o.id)));
    await audit(app.id, input.actor, "payment.confirmed", {
      kind: input.kind,
      amount: paid.amount,
      method: input.method,
      paymentId: paid.id,
      razorpayPaymentId: input.razorpayPaymentId,
      manualReference: input.manualReference,
    }, tx);

    let next: Next = "paymentReceipt";
    if (input.kind === "BOOKING" && app.stage === "BOOKING_PENDING") {
      await changeStage(app.id, "BOOKING_PENDING", "NAME_PENDING", input.actor, { reminderStatus: "STOPPED", nextReminderAt: null, needsCall: false }, tx);
      next = "bookingReceipt";
    } else if (input.kind === "ADVANCE" && app.stage === "ADVANCE_PENDING") {
      await changeStage(
        app.id,
        "ADVANCE_PENDING",
        "ONBOARDING",
        input.actor,
        { reminderStatus: "ACTIVE", reminderCount: 0, reminderAnchorAt: now, nextReminderAt: nextDocReminderAt(0, now), needsCall: false },
        tx,
      );
      next = "portalUnlocked";
    }
    // Zoho: mark the payment field Paid, sent after the commit. Not when Zoho itself reported it.
    if (input.actor.type !== "ZOHO") await queueZohoUpdate(app.id, app.zohoDealId, { [zohoFields()[input.kind]]: "Paid" }, tx);
    // Razorpay links of requests that are no longer open must not take money any more.
    const toCancel = [...others.map((o) => o.razorpayLinkId), input.method === "MANUAL" ? paid.razorpayLinkId : null].filter((x): x is string => Boolean(x));
    return { result: "paid" as const, payment: paid, app, next, toCancel };
  });

  if (out.result !== "paid") return { alreadyPaid: true, duplicate: out.result === "duplicate", payment: out.payment };

  // After the commit: side effects. None of these can undo the payment.
  const { app, payment: paid, next, toCancel } = out;
  await Promise.all(toCancel.map((id) => cancelPaymentLink(id)));
  const company = app.approvedName ?? app.proposedNames[0] ?? "your company";
  if (next === "bookingReceipt") {
    await sendWhatsApp({ template: "bookingReceipt", phone: client.phone, userName: client.name, params: [client.name, formatINR(paid.amount), receiptUrl(paid.id)], applicationId: app.id });
  } else if (next === "portalUnlocked") {
    await sendWhatsApp({ template: "portalUnlocked", phone: client.phone, userName: client.name, params: [client.name, company, await createAccessLink(app.id)], applicationId: app.id });
  } else {
    await sendWhatsApp({
      template: "paymentReceipt",
      phone: client.phone,
      userName: client.name,
      params: [client.name, formatINR(paid.amount), PAYMENT_LABEL[input.kind], receiptUrl(paid.id)],
      applicationId: app.id,
    });
  }
  await flushZohoOutbox({ applicationId: app.id });
  return { alreadyPaid: false, duplicate: false, payment: paid };
}

// ---------------------------------------------------------------------------------------------
// Razorpay → FlowIQ: one entry point for the webhook, the return page and reconciliation
// ---------------------------------------------------------------------------------------------
export type SyncOutcome = "paid" | "already_paid" | "duplicate" | "pending" | "closed" | "mismatch" | "unmatched";

/**
 * Applies a payment link's status as reported by Razorpay (a verified webhook or the API).
 * Checks the amount and currency before anything is confirmed.
 */
export async function syncPaymentLink(s: LinkState): Promise<{ outcome: SyncOutcome; request: PaymentRequest | null }> {
  const db = getDb();
  let [request] = await db.select().from(paymentRequests).where(eq(paymentRequests.razorpayLinkId, s.linkId)).limit(1);
  // The link exists at Razorpay but saving its id failed: match it by our reference instead.
  if (!request && s.referenceId) {
    const [byRef] = await db.select().from(paymentRequests).where(eq(paymentRequests.id, s.referenceId)).limit(1);
    if (byRef && !byRef.razorpayLinkId) {
      request = (await db.update(paymentRequests).set({ razorpayLinkId: s.linkId }).where(eq(paymentRequests.id, byRef.id)).returning())[0];
    }
  }
  if (!request) return { outcome: "unmatched", request: null };
  await db.update(paymentRequests).set({ checkedAt: new Date() }).where(eq(paymentRequests.id, request.id));

  if (s.status === "paid") {
    if (s.currency !== "INR" || s.amount !== request.amount || s.amountPaid < request.amount) {
      const alert = `Razorpay reports ${s.amountPaid / 100} ${s.currency} paid on the ${PAYMENT_LABEL[request.kind]} link, but ${formatINR(request.amount)} was asked for. Check it in Razorpay before recording it.`;
      const [app] = await db.select({ alert: applications.paymentAlert }).from(applications).where(eq(applications.id, request.applicationId));
      if (app?.alert !== alert) {
        await db.update(applications).set({ paymentAlert: alert, needsCall: true }).where(eq(applications.id, request.applicationId));
        await audit(request.applicationId, { type: "RAZORPAY" }, "payment.amount_mismatch", { expected: request.amount, paid: s.amountPaid, currency: s.currency, linkId: s.linkId });
      }
      return { outcome: "mismatch", request };
    }
    if (!s.paymentId) return { outcome: "pending", request };
    const r = await confirmPayment({
      applicationId: request.applicationId,
      kind: request.kind,
      method: "RAZORPAY_LINK",
      actor: { type: "RAZORPAY" },
      paymentRequestId: request.id,
      razorpayPaymentId: s.paymentId,
    });
    return { outcome: r.duplicate ? "duplicate" : r.alreadyPaid ? "already_paid" : "paid", request: r.payment };
  }

  if (s.status === "expired" || s.status === "cancelled") {
    const [closed] = await db
      .update(paymentRequests)
      .set({ status: s.status === "expired" ? "EXPIRED" : "CANCELLED" })
      .where(and(eq(paymentRequests.id, request.id), eq(paymentRequests.status, "CREATED")))
      .returning();
    if (closed) await audit(request.applicationId, { type: "RAZORPAY" }, "payment.link_closed", { kind: request.kind, status: s.status });
    return { outcome: "closed", request: closed ?? request };
  }
  return { outcome: "pending", request }; // created / partially_paid: the client hasn't finished paying
}

/**
 * When Razorpay sends the client back to /pay/return. The query is only trusted after its
 * signature checks out, and even then the status is read from Razorpay's API, not the URL.
 */
export async function verifyReturn(q: { linkId: string; referenceId: string; status: string; paymentId: string; signature: string }) {
  if (!razorpayConfigured() || !verifyCallbackSignature(q)) return { valid: false as const };
  return { valid: true as const, ...(await syncPaymentLink(await fetchPaymentLink(q.linkId))) };
}

export type ReconcileSummary = { checked: number; confirmed: number; closed: number; errors: number };

/**
 * Safety net for missed webhooks (server down, wrong URL, local development): asks Razorpay about
 * open links, least recently checked first. Runs with the reminder job every 30 minutes.
 */
export async function reconcileOpenPayments(limit = 50): Promise<ReconcileSummary> {
  const summary: ReconcileSummary = { checked: 0, confirmed: 0, closed: 0, errors: 0 };
  if (!razorpayConfigured()) return summary;
  const db = getDb();
  const open = await db
    .select()
    .from(paymentRequests)
    .where(and(eq(paymentRequests.status, "CREATED"), isNotNull(paymentRequests.razorpayLinkId)))
    .orderBy(sql`${paymentRequests.checkedAt} asc nulls first`)
    .limit(limit);
  for (const p of open) {
    summary.checked++;
    try {
      const r = await syncPaymentLink(await fetchPaymentLink(p.razorpayLinkId!));
      if (r.outcome === "paid") summary.confirmed++;
      if (r.outcome === "closed") summary.closed++;
    } catch (e) {
      summary.errors++;
      await db.update(paymentRequests).set({ checkedAt: new Date() }).where(eq(paymentRequests.id, p.id));
      console.warn("[reconcile]", p.id, e instanceof Error ? e.message : e);
    }
  }
  return summary;
}

// ---------------------------------------------------------------------------------------------
export async function findPaid(applicationId: string, kind: PaymentKind): Promise<PaymentRequest | null> {
  return (await latestOfKind(applicationId, kind)).find((r) => r.status === "PAID") ?? null;
}

export async function findByRazorpayLink(linkId: string): Promise<PaymentRequest | null> {
  const [row] = await getDb().select().from(paymentRequests).where(eq(paymentRequests.razorpayLinkId, linkId)).limit(1);
  return row ?? null;
}

export async function getPayment(paymentId: string): Promise<PaymentRequest> {
  const [row] = await getDb().select().from(paymentRequests).where(eq(paymentRequests.id, paymentId)).limit(1);
  if (!row) throw notFound("Payment not found");
  return row;
}

export async function setApplicationNeedsCall(applicationId: string, needsCall: boolean) {
  await getDb().update(applications).set({ needsCall }).where(eq(applications.id, applicationId));
}

/** CS: the payment alert (paid twice, wrong amount) has been dealt with. */
export async function clearPaymentAlert(applicationId: string, actor: Actor) {
  const [row] = await getDb()
    .update(applications)
    .set({ paymentAlert: null, needsCall: false })
    .where(and(eq(applications.id, applicationId), isNotNull(applications.paymentAlert)))
    .returning({ id: applications.id });
  if (row) await audit(applicationId, actor, "payment.alert_cleared");
}

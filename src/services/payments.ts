import "server-only";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { getDb } from "@/db";
import { applications, paymentRequests, type Application, type Client, type PaymentKind, type PaymentRequest } from "@/db/schema";
import { amountFor } from "@/domain/fees";
import { nextDocReminderAt } from "@/domain/reminders";
import { createAccessLink } from "@/lib/auth";
import { signValue } from "@/lib/crypto";
import { devToolsEnabled, env } from "@/lib/env";
import { AppError, notFound } from "@/lib/errors";
import { formatINR } from "@/lib/money";
import { audit, type Actor, SYSTEM } from "./audit";
import { changeStage, feeSplitFor, getApplicationWithClient } from "./applications";
import { cancelPaymentLink, createPaymentLink, razorpayConfigured } from "./razorpay";
import { sendWhatsApp } from "./whatsapp";
import { updateZohoDeal, zohoFields } from "./zoho";

export const PAYMENT_LABEL: Record<PaymentKind, string> = {
  BOOKING: "Booking amount",
  ADVANCE: "50% of the fee",
  FINAL: "Balance fee",
};

// A link that expires within this window is treated as expired, so the client never opens a dead link.
const EXPIRY_GRACE_MS = 15 * 60 * 1000;

export function receiptUrl(paymentId: string): string {
  return `${env().APP_URL}/receipt/${paymentId}?s=${signValue(paymentId)}`;
}

function isUsable(p: PaymentRequest, now = Date.now()): boolean {
  return p.status === "CREATED" && Boolean(p.shortUrl) && (!p.expiresAt || p.expiresAt.getTime() > now + EXPIRY_GRACE_MS);
}

async function latestOfKind(applicationId: string, kind: PaymentKind): Promise<PaymentRequest[]> {
  return getDb()
    .select()
    .from(paymentRequests)
    .where(and(eq(paymentRequests.applicationId, applicationId), eq(paymentRequests.kind, kind)))
    .orderBy(desc(paymentRequests.createdAt));
}

/** Creates the request row and a payment link (Razorpay, or a local test page when DEV_TOOLS=1). */
async function createRequest(app: Application, client: Client, kind: PaymentKind): Promise<PaymentRequest> {
  const db = getDb();
  const amount = amountFor(kind, feeSplitFor(app));
  if (amount <= 0) throw new AppError("Nothing is due for this payment.", 409, "NOTHING_DUE");
  const [row] = await db.insert(paymentRequests).values({ applicationId: app.id, kind, amount }).returning();
  const req = row!;

  let link: { id: string | null; shortUrl: string; expiresAt: Date };
  if (razorpayConfigured()) {
    try {
      const l = await createPaymentLink({
        referenceId: req.id,
        amountPaise: amount,
        description: `${PAYMENT_LABEL[kind]} – ${app.approvedName ?? app.proposedNames[0] ?? "Company registration"} (${app.ref})`,
        customer: { name: client.name, phone: client.phone, email: client.email },
        notes: { applicationId: app.id, ref: app.ref, kind },
        callbackUrl: `${env().APP_URL}/app?paid=${kind.toLowerCase()}`,
      });
      link = l;
    } catch (e) {
      await db.update(paymentRequests).set({ status: "CANCELLED" }).where(eq(paymentRequests.id, req.id));
      await audit(app.id, SYSTEM, "payment.link_failed", { kind, error: e instanceof Error ? e.message : String(e) });
      throw new AppError("We couldn't create the payment link. Please try again in a minute.", 502, "PAYMENT_LINK_FAILED");
    }
  } else if (devToolsEnabled()) {
    link = { id: null, shortUrl: `${env().APP_URL}/dev/pay/${req.id}`, expiresAt: new Date(Date.now() + env().PAYMENT_LINK_EXPIRY_DAYS * 86400000) };
  } else {
    await db.update(paymentRequests).set({ status: "CANCELLED" }).where(eq(paymentRequests.id, req.id));
    throw new AppError("Online payment isn't set up yet. Please pay by UPI QR and share the reference with your advisor.", 503, "PAYMENTS_NOT_CONFIGURED");
  }

  const [updated] = await db
    .update(paymentRequests)
    .set({ razorpayLinkId: link.id, shortUrl: link.shortUrl, expiresAt: link.expiresAt })
    .where(eq(paymentRequests.id, req.id))
    .returning();
  await audit(app.id, SYSTEM, "payment.link_created", { kind, amount, paymentId: req.id });
  return updated!;
}

export type ActivePayment = { request: PaymentRequest; reissued: boolean } | { paid: PaymentRequest } | null;

/**
 * Returns a payment link the client can use right now. When the last link has expired,
 * a new one is created and (if `notifyOnReissue`) sent on WhatsApp again.
 */
export async function ensureActivePayment(applicationId: string, kind: PaymentKind, opts: { notifyOnReissue: boolean }): Promise<ActivePayment> {
  const db = getDb();
  const { app, client } = await getApplicationWithClient(applicationId);
  const rows = await latestOfKind(applicationId, kind);
  const paid = rows.find((r) => r.status === "PAID");
  if (paid) return { paid };

  const usable = rows.find((r) => isUsable(r));
  if (usable) return { request: usable, reissued: false };

  const stale = rows.filter((r) => r.status === "CREATED");
  if (stale.length) {
    await db.update(paymentRequests).set({ status: "EXPIRED" }).where(inArray(paymentRequests.id, stale.map((s) => s.id)));
    await Promise.all(stale.filter((s) => s.razorpayLinkId).map((s) => cancelPaymentLink(s.razorpayLinkId!)));
  }
  const request = await createRequest(app, client, kind);
  const reissued = stale.length > 0;
  if (reissued && opts.notifyOnReissue) {
    await sendWhatsApp({
      template: "paymentLink",
      phone: client.phone,
      userName: client.name,
      params: [client.name, formatINR(request.amount), PAYMENT_LABEL[kind], request.shortUrl!],
      applicationId,
    });
    await audit(applicationId, SYSTEM, "payment.link_reissued", { kind, paymentId: request.id });
  }
  return { request, reissued };
}

/** First message after a deal is created: ₹2,000 link + portal link. */
export async function sendBookingRequest(applicationId: string): Promise<void> {
  const { app, client } = await getApplicationWithClient(applicationId);
  const portalLink = await createAccessLink(app.id);
  let payLink = portalLink; // the portal shows the link or UPI QR if Razorpay is unavailable
  try {
    const active = await ensureActivePayment(applicationId, "BOOKING", { notifyOnReissue: false });
    if (active && "paid" in active) return;
    if (active) payLink = active.request.shortUrl!;
  } catch (e) {
    await audit(app.id, SYSTEM, "payment.link_failed", { kind: "BOOKING", error: e instanceof Error ? e.message : String(e) });
  }
  await sendWhatsApp({
    template: "bookingRequest",
    phone: client.phone,
    userName: client.name,
    params: [client.name, app.proposedNames[0] ?? "your company", formatINR(feeSplitFor(app).booking), payLink, portalLink],
    applicationId,
  });
}

/** CS action: ask for the balance fee. */
export async function requestFinalPayment(applicationId: string, actor: Actor): Promise<void> {
  const { app, client } = await getApplicationWithClient(applicationId);
  if (!["ONBOARDING", "DOCS_COMPLETE", "VERIFIED", "COMPLETED"].includes(app.stage)) {
    throw new AppError("The balance can be requested after the 50% payment.", 409, "WRONG_STAGE");
  }
  const active = await ensureActivePayment(applicationId, "FINAL", { notifyOnReissue: false });
  if (!active || "paid" in active) throw new AppError("The balance fee is already paid.", 409, "ALREADY_PAID");
  await sendWhatsApp({
    template: "finalRequest",
    phone: client.phone,
    userName: client.name,
    params: [client.name, formatINR(active.request.amount), active.request.shortUrl!],
    applicationId,
  });
  await audit(applicationId, actor, "payment.final_requested", { paymentId: active.request.id });
}

/** CS action: send the current link again (creates a fresh one if it expired). */
export async function resendPaymentLink(applicationId: string, kind: PaymentKind, actor: Actor): Promise<void> {
  const { client } = await getApplicationWithClient(applicationId);
  const active = await ensureActivePayment(applicationId, kind, { notifyOnReissue: false });
  if (!active || "paid" in active) throw new AppError("This payment is already received.", 409, "ALREADY_PAID");
  await sendWhatsApp({
    template: "paymentLink",
    phone: client.phone,
    userName: client.name,
    params: [client.name, formatINR(active.request.amount), PAYMENT_LABEL[kind], active.request.shortUrl!],
    applicationId,
  });
  await audit(applicationId, actor, "payment.link_resent", { kind, paymentId: active.request.id });
}

export type ConfirmInput = {
  applicationId: string;
  kind: PaymentKind;
  method: "RAZORPAY_LINK" | "MANUAL";
  actor: Actor;
  paymentRequestId?: string; // known for Razorpay webhooks
  razorpayPaymentId?: string;
  manualReference?: string; // UTR / UPI ref for QR payments
};

/**
 * Records a payment and moves the workflow on. Safe to call twice (webhook retries,
 * Zoho and CS both confirming): the second call changes nothing.
 *  - BOOKING → name application can start; receipt sent; booking follow-ups stop
 *  - ADVANCE → portal unlocks; "portal unlocked" WhatsApp; document reminders start
 *  - FINAL   → receipt sent
 * Payments through a Razorpay link are written back to Zoho; QR payments are updated in Zoho by sales.
 */
export async function confirmPayment(input: ConfirmInput): Promise<{ alreadyPaid: boolean; payment: PaymentRequest }> {
  const db = getDb();
  const { app, client } = await getApplicationWithClient(input.applicationId);
  const rows = await latestOfKind(app.id, input.kind);
  const alreadyPaid = rows.find((r) => r.status === "PAID");
  if (alreadyPaid) return { alreadyPaid: true, payment: alreadyPaid };

  // Prefer the exact request (webhook), else the newest open one, else create a manual record.
  let target = input.paymentRequestId ? rows.find((r) => r.id === input.paymentRequestId) : rows.find((r) => r.status === "CREATED") ?? rows[0];
  if (!target) {
    const amount = amountFor(input.kind, feeSplitFor(app));
    target = (await db.insert(paymentRequests).values({ applicationId: app.id, kind: input.kind, amount }).returning())[0]!;
  }

  const now = new Date();
  const [paid] = await db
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
  if (!paid) {
    const [again] = await db.select().from(paymentRequests).where(eq(paymentRequests.id, target.id));
    return { alreadyPaid: true, payment: again! };
  }

  // Close any other open links for the same payment so the client can't pay twice.
  const others = rows.filter((r) => r.id !== paid.id && r.status === "CREATED");
  if (others.length) {
    await db.update(paymentRequests).set({ status: "CANCELLED" }).where(inArray(paymentRequests.id, others.map((o) => o.id)));
    await Promise.all(others.filter((o) => o.razorpayLinkId).map((o) => cancelPaymentLink(o.razorpayLinkId!)));
  }
  await audit(app.id, input.actor, "payment.confirmed", {
    kind: input.kind,
    amount: paid.amount,
    method: input.method,
    paymentId: paid.id,
    razorpayPaymentId: input.razorpayPaymentId,
    manualReference: input.manualReference,
  });

  if (input.kind === "BOOKING" && app.stage === "BOOKING_PENDING") {
    await changeStage(app.id, "BOOKING_PENDING", "NAME_PENDING", input.actor, {
      reminderStatus: "STOPPED",
      nextReminderAt: null,
      needsCall: false,
    });
    await sendWhatsApp({
      template: "bookingReceipt",
      phone: client.phone,
      userName: client.name,
      params: [client.name, formatINR(paid.amount), receiptUrl(paid.id)],
      applicationId: app.id,
    });
  } else if (input.kind === "ADVANCE" && app.stage === "ADVANCE_PENDING") {
    await changeStage(app.id, "ADVANCE_PENDING", "ONBOARDING", input.actor, {
      reminderStatus: "ACTIVE",
      reminderCount: 0,
      reminderAnchorAt: now,
      nextReminderAt: nextDocReminderAt(0, now),
      needsCall: false,
    });
    await sendWhatsApp({
      template: "portalUnlocked",
      phone: client.phone,
      userName: client.name,
      params: [client.name, app.approvedName ?? app.proposedNames[0] ?? "your company", await createAccessLink(app.id)],
      applicationId: app.id,
    });
  } else {
    await sendWhatsApp({
      template: "paymentReceipt",
      phone: client.phone,
      userName: client.name,
      params: [client.name, formatINR(paid.amount), PAYMENT_LABEL[input.kind], receiptUrl(paid.id)],
      applicationId: app.id,
    });
  }

  if (input.method === "RAZORPAY_LINK") {
    const f = zohoFields();
    const ok = await updateZohoDeal(app.zohoDealId, { [f[input.kind]]: "Paid" });
    if (app.zohoDealId) await audit(app.id, SYSTEM, ok ? "zoho.updated" : "zoho.update_skipped", { field: f[input.kind] });
  }
  return { alreadyPaid: false, payment: paid };
}

/** Finds our payment request from a Razorpay payment link id. */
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

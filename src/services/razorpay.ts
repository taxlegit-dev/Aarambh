import "server-only";
import { z } from "zod";
import { hmacSha256Hex, safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";

const API = "https://api.razorpay.com/v1";
let warnedTestKey = false;

export function razorpayConfigured(): boolean {
  const e = env();
  const ok = Boolean(e.RAZORPAY_KEY_ID && e.RAZORPAY_KEY_SECRET);
  if (ok && !warnedTestKey && e.NODE_ENV === "production" && e.RAZORPAY_KEY_ID!.startsWith("rzp_test_")) {
    warnedTestKey = true;
    console.warn("[razorpay] TEST keys are in use in production mode: no real money will be collected.");
  }
  return ok;
}

function authHeader(): string {
  const e = env();
  return "Basic " + Buffer.from(`${e.RAZORPAY_KEY_ID}:${e.RAZORPAY_KEY_SECRET}`).toString("base64");
}

export type CreatedLink = { id: string; shortUrl: string; expiresAt: Date };

/** Creates a Razorpay Payment Link. Razorpay's own SMS/email notifications are off; we send WhatsApp. */
export async function createPaymentLink(input: {
  referenceId: string; // our PaymentRequest id
  amountPaise: number;
  description: string;
  customer: { name: string; phone: string; email?: string | null };
  notes: Record<string, string>;
  callbackUrl: string;
}): Promise<CreatedLink> {
  const e = env();
  const expireBy = Math.floor(Date.now() / 1000) + e.PAYMENT_LINK_EXPIRY_DAYS * 86400;
  const res = await fetch(`${API}/payment_links`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: authHeader() },
    body: JSON.stringify({
      amount: input.amountPaise,
      currency: "INR",
      accept_partial: false,
      description: input.description.slice(0, 2048),
      reference_id: input.referenceId,
      expire_by: expireBy,
      customer: { name: input.customer.name, contact: `+91${input.customer.phone}`, ...(input.customer.email ? { email: input.customer.email } : {}) },
      notify: { sms: false, email: false },
      reminder_enable: false,
      notes: input.notes,
      callback_url: input.callbackUrl,
      callback_method: "get",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => ({}))) as { id?: string; short_url?: string; error?: { description?: string } };
  if (!res.ok || !data.id || !data.short_url) {
    throw new Error(`Razorpay payment link failed: ${data.error?.description ?? res.status}`);
  }
  return { id: data.id, shortUrl: data.short_url, expiresAt: new Date(expireBy * 1000) };
}

/** Best effort: cancels an old link so the client can't pay twice. */
export async function cancelPaymentLink(linkId: string): Promise<void> {
  if (!razorpayConfigured()) return;
  await fetch(`${API}/payment_links/${encodeURIComponent(linkId)}/cancel`, {
    method: "POST",
    headers: { Authorization: authHeader() },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined);
}

// What we need from a payment link, whether it came from a webhook or from the API.
const linkEntity = z.object({
  id: z.string(),
  reference_id: z.string().nullish(),
  status: z.string(), // created | partially_paid | paid | expired | cancelled
  amount: z.number(),
  amount_paid: z.number().nullish(),
  currency: z.string(),
  payments: z
    .array(z.object({ payment_id: z.string(), status: z.string(), amount: z.number().nullish() }))
    .nullish(),
});

export type LinkState = {
  linkId: string;
  referenceId: string | null;
  status: string;
  amount: number;
  amountPaid: number;
  currency: string;
  paymentId: string | null; // the captured payment, when paid
};

export function toLinkState(entity: unknown, paymentEntity?: { id?: string; status?: string } | null): LinkState {
  const l = linkEntity.parse(entity);
  const captured = l.payments?.find((p) => p.status === "captured")?.payment_id;
  const fromEvent = paymentEntity?.id && (!paymentEntity.status || paymentEntity.status === "captured") ? paymentEntity.id : undefined;
  return {
    linkId: l.id,
    referenceId: l.reference_id ?? null,
    status: l.status,
    amount: l.amount,
    amountPaid: l.amount_paid ?? 0,
    currency: l.currency,
    paymentId: fromEvent ?? captured ?? null,
  };
}

/** Reads a payment link's current status straight from Razorpay (the source of truth). */
export async function fetchPaymentLink(linkId: string): Promise<LinkState> {
  const res = await fetch(`${API}/payment_links/${encodeURIComponent(linkId)}`, {
    headers: { Authorization: authHeader() },
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Razorpay link fetch failed: HTTP ${res.status}`);
  return toLinkState(await res.json());
}

/** Checks the X-Razorpay-Signature header against the raw request body. */
export function verifyRazorpayWebhook(rawBody: string, signature: string | null): boolean {
  const secret = env().RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  return safeEqual(hmacSha256Hex(secret, rawBody), signature);
}

/**
 * Checks the parameters Razorpay adds when it sends the client back to our callback URL.
 * Signed with the key secret over: link_id|reference_id|status|payment_id.
 */
export function verifyCallbackSignature(p: { linkId: string; referenceId: string; status: string; paymentId: string; signature: string }): boolean {
  const secret = env().RAZORPAY_KEY_SECRET;
  if (!secret || !p.signature) return false;
  return safeEqual(hmacSha256Hex(secret, `${p.linkId}|${p.referenceId}|${p.status}|${p.paymentId}`), p.signature);
}

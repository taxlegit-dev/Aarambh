import "server-only";
import { hmacSha256Hex, safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";

export function razorpayConfigured(): boolean {
  const e = env();
  return Boolean(e.RAZORPAY_KEY_ID && e.RAZORPAY_KEY_SECRET);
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
  const res = await fetch("https://api.razorpay.com/v1/payment_links", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Basic " + Buffer.from(`${e.RAZORPAY_KEY_ID}:${e.RAZORPAY_KEY_SECRET}`).toString("base64"),
    },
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
  const e = env();
  await fetch(`https://api.razorpay.com/v1/payment_links/${encodeURIComponent(linkId)}/cancel`, {
    method: "POST",
    headers: { Authorization: "Basic " + Buffer.from(`${e.RAZORPAY_KEY_ID}:${e.RAZORPAY_KEY_SECRET}`).toString("base64") },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined);
}

/** Checks the X-Razorpay-Signature header against the raw request body. */
export function verifyRazorpayWebhook(rawBody: string, signature: string | null): boolean {
  const secret = env().RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  return safeEqual(hmacSha256Hex(secret, rawBody), signature);
}

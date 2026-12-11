import "server-only";
import { getDb } from "@/db";
import { messageLogs } from "@/db/schema";
import { env } from "@/lib/env";

// Each template is an AiSensy API campaign. The param order below must match the
// {{1}}, {{2}}… placeholders of the approved WhatsApp template (see README).
export const TEMPLATES = {
  bookingRequest: { envVar: "WA_BOOKING_REQUEST", fallback: "aarambh_booking_request", params: ["name", "company", "amount", "pay link", "portal link"] },
  bookingFollowup: { envVar: "WA_BOOKING_FOLLOWUP", fallback: "aarambh_booking_followup", params: ["name", "amount", "pay link"] },
  bookingReceipt: { envVar: "WA_BOOKING_RECEIPT", fallback: "aarambh_booking_receipt", params: ["name", "amount", "receipt link"] },
  nameRejected: { envVar: "WA_NAME_REJECTED", fallback: "aarambh_name_rejected", params: ["name", "reason", "portal link"] },
  advanceRequest: { envVar: "WA_ADVANCE_REQUEST", fallback: "aarambh_advance_request", params: ["name", "approved name", "amount", "pay link", "login id", "password", "portal link"] },
  portalUnlocked: { envVar: "WA_PORTAL_UNLOCKED", fallback: "aarambh_portal_unlocked", params: ["name", "company", "portal link"] },
  docsPending: { envVar: "WA_DOCS_PENDING", fallback: "aarambh_docs_pending", params: ["name", "count", "missing list", "portal link"] },
  docRejected: { envVar: "WA_DOC_REJECTED", fallback: "aarambh_doc_rejected", params: ["name", "document", "reason", "portal link"] },
  docsComplete: { envVar: "WA_DOCS_COMPLETE", fallback: "aarambh_docs_complete", params: ["name", "company"] },
  finalRequest: { envVar: "WA_FINAL_REQUEST", fallback: "aarambh_final_request", params: ["name", "amount", "pay link"] },
  paymentReceipt: { envVar: "WA_PAYMENT_RECEIPT", fallback: "aarambh_payment_receipt", params: ["name", "amount", "payment for", "receipt link"] },
  paymentLink: { envVar: "WA_PAYMENT_LINK", fallback: "aarambh_payment_link", params: ["name", "amount", "payment for", "pay link"] },
  loginLink: { envVar: "WA_LOGIN_LINK", fallback: "aarambh_login_link", params: ["name", "portal link"] },
} as const;

export type TemplateKey = keyof typeof TEMPLATES;

function campaignName(key: TemplateKey): string {
  const t = TEMPLATES[key];
  return process.env[t.envVar] || t.fallback;
}

export type SendResult = { status: "SENT" | "SKIPPED" | "FAILED"; error?: string };

/**
 * Sends a WhatsApp template through AiSensy and logs it. Never throws: a failed
 * message must not undo a payment or an upload. Retries twice on network errors.
 */
export async function sendWhatsApp(opts: {
  template: TemplateKey;
  phone: string; // 10 digits
  userName: string;
  params: string[];
  applicationId?: string | null;
}): Promise<SendResult> {
  const { template, phone, userName, params, applicationId } = opts;
  const expected = TEMPLATES[template].params.length;
  const campaign = campaignName(template);
  let result: SendResult;

  if (params.length !== expected) {
    result = { status: "FAILED", error: `Template ${template} expects ${expected} params, got ${params.length}` };
  } else if (!env().AISENSY_API_KEY) {
    result = { status: "SKIPPED", error: "AISENSY_API_KEY not set" };
    if (env().NODE_ENV !== "production") console.info(`[whatsapp:skipped] ${campaign} → ${phone}`, params);
  } else {
    result = await post(campaign, phone, userName, params);
  }

  await getDb()
    .insert(messageLogs)
    .values({ applicationId: applicationId ?? null, template: campaign, phone, params: redact(template, params), status: result.status, error: result.error ?? null });
  return result;
}

// Passwords and login-link tokens are never written to the message log:
// anyone reading the log could otherwise sign in as the client.
export function redact(template: TemplateKey, params: string[]): string[] {
  return params.map((p, i) => (template === "advanceRequest" && i === 5 ? "••••••" : p.replace(/\/l\/[A-Za-z0-9_-]{8,}/g, "/l/••••••")));
}

async function post(campaign: string, phone: string, userName: string, params: string[]): Promise<SendResult> {
  const body = JSON.stringify({
    apiKey: env().AISENSY_API_KEY,
    campaignName: campaign,
    destination: `91${phone}`,
    userName: userName.slice(0, 60),
    templateParams: params,
    source: "aarambh-revamp",
  });
  let lastError = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("https://backend.aisensy.com/campaign/t1/api/v2", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return { status: "SENT" };
      lastError = `AiSensy HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`;
      if (res.status < 500) break; // a 4xx won't succeed on retry
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
  }
  return { status: "FAILED", error: lastError };
}

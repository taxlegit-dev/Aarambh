import "server-only";
import { getDb } from "@/db";
import { messageLogs } from "@/db/schema";
import { env } from "@/lib/env";

// WhatsApp through SmartPing (RML Connect). A business may only start a chat with a
// template Meta has approved, so every message here is a template with its blanks filled in.
// The value of each WA_* setting is the template name as approved in SmartPing, and the
// param order below must match its {{1}}, {{2}}… placeholders (see README).
const SMARTPING_API_URL = "https://apis.rmlconnect.net/wba/v1/messages";

export const TEMPLATES = {
  bookingRequest: { envVar: "WA_BOOKING_REQUEST", fallback: "aarambh_booking_request", params: ["name", "company", "amount", "pay link"] },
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

export function templateName(key: TemplateKey): string {
  const t = TEMPLATES[key];
  return process.env[t.envVar] || t.fallback;
}

export type SendResult = { status: "SENT" | "SKIPPED" | "FAILED"; error?: string; providerMessageId?: string };

/**
 * Sends a WhatsApp template through SmartPing and logs it. Never throws: a failed
 * message must not undo a payment or an upload. Retries twice on network/5xx errors.
 */
export async function sendWhatsApp(opts: {
  template: TemplateKey;
  phone: string; // 10 digits
  userName: string; // kept for callers and logs; SmartPing templates take only the {{n}} values
  params: string[];
  applicationId?: string | null;
}): Promise<SendResult> {
  const { template, phone, params, applicationId } = opts;
  const expected = TEMPLATES[template].params.length;
  const name = templateName(template);
  let result: SendResult;

  if (params.length !== expected) {
    result = { status: "FAILED", error: `Template ${template} expects ${expected} params, got ${params.length}` };
  } else if (!/^[6-9]\d{9}$/.test(phone)) {
    result = { status: "FAILED", error: "Invalid phone number" };
  } else if (!env().SMARTPING_AUTH_KEY) {
    result = { status: "SKIPPED", error: "SMARTPING_AUTH_KEY not set" };
    if (env().NODE_ENV !== "production") console.info(`[whatsapp:skipped] ${name} → ${phone}`, params);
  } else {
    result = await post(name, phone, params);
  }

  await getDb()
    .insert(messageLogs)
    .values({
      applicationId: applicationId ?? null,
      template: name,
      phone,
      params: redact(template, params),
      status: result.status,
      error: result.error ?? null,
      providerMessageId: result.providerMessageId ?? null,
    });
  return result;
}

// Passwords and login-link tokens are never written to the message log:
// anyone reading the log could otherwise sign in as the client.
export function redact(template: TemplateKey, params: string[]): string[] {
  return params.map((p, i) => (template === "advanceRequest" && i === 5 ? "••••••" : p.replace(/\/l\/[A-Za-z0-9_-]{8,}/g, "/l/••••••")));
}

/** WhatsApp rejects a template value with a line break, a tab or more than four spaces in a row. */
export function templateValue(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, 1000);
}

async function post(template: string, phone: string, params: string[]): Promise<SendResult> {
  const body = JSON.stringify({
    phone: `+91${phone}`,
    media: {
      type: "media_template",
      template_name: template,
      lang_code: env().SMARTPING_LANG,
      body: params.map((p) => ({ text: templateValue(p) })),
    },
  });
  let lastError = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(SMARTPING_API_URL, {
        method: "POST",
        headers: { accept: "application/json", authorization: env().SMARTPING_AUTH_KEY!, "content-type": "application/json" },
        body,
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return { status: "SENT", providerMessageId: messageIdFrom(await res.text()) };
      lastError = `SmartPing HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`;
      if (res.status < 500) break; // a 4xx won't succeed on retry
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
  }
  return { status: "FAILED", error: lastError };
}

/**
 * The message id in SmartPing's answer, so delivery reports can be matched to the message.
 * The exact shape isn't documented for every account, so the usual places are tried.
 */
export function messageIdFrom(text: string): string | undefined {
  let b: unknown;
  try {
    b = JSON.parse(text);
  } catch {
    return undefined;
  }
  const o = (b ?? {}) as Record<string, unknown>;
  const data = (o.data ?? {}) as Record<string, unknown>;
  const messages = (Array.isArray(o.messages) ? o.messages : Array.isArray(data.messages) ? data.messages : []) as Record<string, unknown>[];
  const id = messages[0]?.id ?? o.message_id ?? o.messageId ?? o.msg_id ?? data.message_id ?? data.messageId ?? data.id ?? o.id ?? o.request_id;
  return typeof id === "string" || typeof id === "number" ? String(id).slice(0, 200) : undefined;
}

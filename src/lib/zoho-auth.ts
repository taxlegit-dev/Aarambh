import "server-only";
import { safeEqual } from "./crypto";
import { env } from "./env";
import { AppError } from "./errors";

/**
 * Zoho workflow webhooks send the shared secret in the X-Webhook-Secret header. Where a Zoho
 * webhook can't set headers, it may instead be a `secret` URL parameter (header preferred:
 * URLs end up in logs).
 */
export function assertZohoSecret(req: Request) {
  const expected = env().ZOHO_WEBHOOK_SECRET;
  const got = req.headers.get("x-webhook-secret") ?? new URL(req.url).searchParams.get("secret");
  if (!expected || !got || !safeEqual(expected, got)) throw new AppError("Unauthorized", 401, "UNAUTHORIZED");
}

/**
 * Zoho webhooks can post raw JSON, form data or URL parameters, depending on how the
 * webhook was set up. All three are read into one flat object.
 */
export async function readZohoBody(req: Request): Promise<Record<string, unknown>> {
  const type = req.headers.get("content-type") ?? "";
  const fromUrl = Object.fromEntries([...new URL(req.url).searchParams].filter(([k]) => k !== "secret"));
  const raw = await req.text();
  if (raw.length > 200_000) throw new AppError("Too large", 413, "TOO_LARGE");
  let body: Record<string, unknown> = {};
  if (raw.trim()) {
    if (type.includes("json") || /^\s*[{[]/.test(raw)) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        // Some setups wrap the fields: {"data": {...}} or [{...}]
        const first = Array.isArray(parsed) ? parsed[0] : parsed;
        body = (first && typeof first === "object" && "data" in first && typeof (first as { data: unknown }).data === "object" ? (first as { data: object }).data : first) as Record<string, unknown>;
      } catch {
        throw new AppError("The webhook body is not valid JSON. Check the raw body in the Zoho webhook.", 400, "INVALID");
      }
    } else {
      body = Object.fromEntries(new URLSearchParams(raw));
    }
  }
  return { ...fromUrl, ...body };
}

/** Zoho sends numbers as text ("15,000.00", "₹ 15000"); an empty merge field arrives as "". */
export function zohoNumber(v: unknown): number | undefined {
  if (typeof v === "number") return v;
  if (typeof v !== "string") return undefined;
  const cleaned = v.replace(/[^\d.]/g, "");
  return cleaned ? Number(cleaned) : undefined;
}

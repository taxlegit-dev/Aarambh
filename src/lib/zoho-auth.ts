import "server-only";
import { safeEqual } from "./crypto";
import { env } from "./env";
import { AppError } from "./errors";

/** Zoho workflow webhooks send the shared secret in the X-Webhook-Secret header. */
export function assertZohoSecret(req: Request) {
  const expected = env().ZOHO_WEBHOOK_SECRET;
  const got = req.headers.get("x-webhook-secret");
  if (!expected || !got || !safeEqual(expected, got)) throw new AppError("Unauthorized", 401, "UNAUTHORIZED");
}

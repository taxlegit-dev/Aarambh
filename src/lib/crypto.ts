import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "./env";

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function hmacSha256Hex(secret: string, body: string | Buffer): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

/** Constant-time comparison of two strings (false when lengths differ). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

// Field-level encryption, ready for any sensitive value that must be kept in full later.
// (Aadhaar numbers are currently stored masked, so nothing needs it yet.)
function key(): Buffer {
  const k = env().DATA_ENCRYPTION_KEY;
  if (!k) throw new Error("DATA_ENCRYPTION_KEY is not set");
  return createHash("sha256").update(k).digest();
}

/** AES-256-GCM. Output: base64url(iv).base64url(tag).base64url(cipher) */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64url")).join(".");
}

export function decrypt(payload: string): string {
  const [iv, tag, enc] = payload.split(".").map((p) => Buffer.from(p, "base64url"));
  if (!iv || !tag || !enc) throw new Error("Bad encrypted payload");
  const d = createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}

/** Signs a value so a public link (like a receipt) can't be guessed or altered. */
export function signValue(value: string): string {
  return hmacSha256Hex(env().SESSION_SECRET, `sig:${value}`).slice(0, 32);
}

export function verifySignedValue(value: string, sig: string): boolean {
  return safeEqual(signValue(value), sig);
}

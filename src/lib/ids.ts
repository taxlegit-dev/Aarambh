// IDs and short references. Uses Web Crypto so it works in Node and the edge runtime.

export function createId(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

// Unambiguous characters (no 0/O, 1/I/L)
const REF_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export function createRef(prefix = "AR"): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += REF_ALPHABET[b % REF_ALPHABET.length];
  return `${prefix}-${out}`;
}

export function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Buffer.from(buf).toString("base64url");
}

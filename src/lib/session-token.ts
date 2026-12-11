// Session tokens (JWT, HS256). Edge-safe: used by middleware and by server code.
import { jwtVerify, SignJWT } from "jose";

export const CLIENT_COOKIE = "ar_client";
export const STAFF_COOKIE = "ar_staff";
export const CLIENT_SESSION_DAYS = 7;
export const STAFF_SESSION_HOURS = 12;

export type ClientClaims = { typ: "client"; sub: string; app: string };
export type StaffClaims = { typ: "staff"; sub: string; role: "CS" | "ADMIN" };
export type Claims = ClientClaims | StaffClaims;

function secret(): Uint8Array {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set (32+ characters)");
  return new TextEncoder().encode(s);
}

export async function signSession(claims: Claims): Promise<string> {
  const ttl = claims.typ === "client" ? `${CLIENT_SESSION_DAYS}d` : `${STAFF_SESSION_HOURS}h`;
  return new SignJWT({ ...claims })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setIssuer("aarambh")
    .setExpirationTime(ttl)
    .sign(secret());
}

/** Returns the claims only when the signature, issuer and expiry are valid. */
export async function verifySession(token: string | undefined): Promise<Claims | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret(), { issuer: "aarambh", algorithms: ["HS256"] });
    if (payload.typ === "client" && typeof payload.sub === "string" && typeof payload.app === "string") {
      return { typ: "client", sub: payload.sub, app: payload.app };
    }
    if (payload.typ === "staff" && typeof payload.sub === "string" && (payload.role === "CS" || payload.role === "ADMIN")) {
      return { typ: "staff", sub: payload.sub, role: payload.role };
    }
    return null;
  } catch {
    return null;
  }
}

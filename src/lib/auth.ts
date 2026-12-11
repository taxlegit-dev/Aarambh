import "server-only";
import bcrypt from "bcryptjs";
import { and, eq, gt } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { accessLinks, applications, clients, staffUsers } from "@/db/schema";
import { sha256 } from "./crypto";
import { env } from "./env";
import { randomToken } from "./ids";
import {
  CLIENT_COOKIE,
  CLIENT_SESSION_DAYS,
  STAFF_COOKIE,
  STAFF_SESSION_HOURS,
  signSession,
  verifySession,
} from "./session-token";

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

export const hashPassword = (plain: string) => bcrypt.hash(plain, 12);
export const checkPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);

/** Readable temporary password for clients, e.g. "Kite-4827-Maple" */
export function generateClientPassword(): string {
  const words = ["Kite", "Maple", "River", "Cedar", "Lotus", "Comet", "Pearl", "Tiger", "Ocean", "Amber", "Falcon", "Orbit"];
  const buf = new Uint8Array(4);
  crypto.getRandomValues(buf);
  const w1 = words[buf[0]! % words.length]!;
  const w2 = words[buf[1]! % words.length]!;
  const num = String(1000 + (((buf[2]! << 8) | buf[3]!) % 9000));
  return `${w1}-${num}-${w2}`;
}

function cookieOptions(maxAgeSec: number) {
  return {
    httpOnly: true,
    secure: env().NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSec,
  };
}

// ---------------- Client sessions ----------------

export async function startClientSession(clientId: string, applicationId: string) {
  const token = await signSession({ typ: "client", sub: clientId, app: applicationId });
  (await cookies()).set(CLIENT_COOKIE, token, cookieOptions(CLIENT_SESSION_DAYS * 86400));
}

export async function endClientSession() {
  (await cookies()).delete(CLIENT_COOKIE);
}

export type ClientSession = { clientId: string; applicationId: string };

export async function getClientSession(): Promise<ClientSession | null> {
  const claims = await verifySession((await cookies()).get(CLIENT_COOKIE)?.value);
  if (!claims || claims.typ !== "client") return null;
  return { clientId: claims.sub, applicationId: claims.app };
}

/** For pages: sends the visitor to /login when not signed in. */
export async function requireClientPage(): Promise<ClientSession> {
  const s = await getClientSession();
  if (!s) redirect("/login");
  return s;
}

export type ClientLoginResult = { ok: true; applicationId: string } | { ok: false; error: string };

export async function loginClientWithPassword(phone: string, password: string): Promise<ClientLoginResult> {
  const db = getDb();
  const [client] = await db.select().from(clients).where(eq(clients.phone, phone)).limit(1);
  const generic = { ok: false as const, error: "Wrong mobile number or password." };
  if (!client || !client.passwordHash) return generic;
  if (client.lockedUntil && client.lockedUntil > new Date()) {
    return { ok: false, error: "Too many attempts. Try again in a few minutes or use the link we sent on WhatsApp." };
  }
  const good = await checkPassword(password, client.passwordHash);
  if (!good) {
    const failed = client.failedLogins + 1;
    await db
      .update(clients)
      .set({
        failedLogins: failed >= MAX_FAILED_LOGINS ? 0 : failed,
        lockedUntil: failed >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCK_MINUTES * 60000) : null,
      })
      .where(eq(clients.id, client.id));
    return generic;
  }
  await db.update(clients).set({ failedLogins: 0, lockedUntil: null }).where(eq(clients.id, client.id));
  const app = await latestApplicationFor(client.id);
  if (!app) return { ok: false, error: "We couldn't find an application for this number. Please contact your advisor." };
  await startClientSession(client.id, app);
  return { ok: true, applicationId: app };
}

async function latestApplicationFor(clientId: string): Promise<string | null> {
  const db = getDb();
  const rows = await db
    .select({ id: applications.id, stage: applications.stage })
    .from(applications)
    .where(eq(applications.clientId, clientId))
    .orderBy(applications.createdAt);
  const active = rows.filter((r) => r.stage !== "CANCELLED");
  return (active.at(-1) ?? rows.at(-1))?.id ?? null;
}

// ---------------- Magic links ----------------

export const ACCESS_LINK_DAYS = 14;

/** Creates a login link for WhatsApp messages. Only the hash is stored. */
export async function createAccessLink(applicationId: string): Promise<string> {
  const token = randomToken(24);
  await getDb()
    .insert(accessLinks)
    .values({
      applicationId,
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + ACCESS_LINK_DAYS * 86400000),
    });
  return `${env().APP_URL}/l/${token}`;
}

export async function consumeAccessLink(token: string): Promise<ClientSession | null> {
  const db = getDb();
  const [row] = await db
    .select({ id: accessLinks.id, applicationId: accessLinks.applicationId, clientId: applications.clientId })
    .from(accessLinks)
    .innerJoin(applications, eq(applications.id, accessLinks.applicationId))
    .where(and(eq(accessLinks.tokenHash, sha256(token)), gt(accessLinks.expiresAt, new Date())))
    .limit(1);
  if (!row) return null;
  await db.update(accessLinks).set({ lastUsedAt: new Date() }).where(eq(accessLinks.id, row.id));
  return { clientId: row.clientId, applicationId: row.applicationId };
}

// ---------------- Staff sessions ----------------

export type StaffSession = { staffId: string; role: "CS" | "ADMIN"; name: string; email: string };

export async function getStaffSession(): Promise<StaffSession | null> {
  const claims = await verifySession((await cookies()).get(STAFF_COOKIE)?.value);
  if (!claims || claims.typ !== "staff") return null;
  // Re-read the user so a disabled account or a role change applies straight away
  const [u] = await getDb().select().from(staffUsers).where(eq(staffUsers.id, claims.sub)).limit(1);
  if (!u || !u.active) return null;
  return { staffId: u.id, role: u.role, name: u.name, email: u.email };
}

export async function requireStaffPage(role?: "ADMIN"): Promise<StaffSession> {
  const s = await getStaffSession();
  if (!s) redirect("/cs/login");
  if (role === "ADMIN" && s.role !== "ADMIN") redirect("/cs");
  return s;
}

export async function loginStaff(email: string, password: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = getDb();
  const [u] = await db.select().from(staffUsers).where(eq(staffUsers.email, email.toLowerCase())).limit(1);
  const generic = { ok: false as const, error: "Wrong email or password." };
  if (!u || !u.active) return generic;
  if (u.lockedUntil && u.lockedUntil > new Date()) return { ok: false, error: "Account locked for 15 minutes after too many attempts." };
  if (!(await checkPassword(password, u.passwordHash))) {
    const failed = u.failedLogins + 1;
    await db
      .update(staffUsers)
      .set({
        failedLogins: failed >= MAX_FAILED_LOGINS ? 0 : failed,
        lockedUntil: failed >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCK_MINUTES * 60000) : null,
      })
      .where(eq(staffUsers.id, u.id));
    return generic;
  }
  await db.update(staffUsers).set({ failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(staffUsers.id, u.id));
  const token = await signSession({ typ: "staff", sub: u.id, role: u.role });
  (await cookies()).set(STAFF_COOKIE, token, cookieOptions(STAFF_SESSION_HOURS * 3600));
  return { ok: true };
}

export async function endStaffSession() {
  (await cookies()).delete(STAFF_COOKIE);
}

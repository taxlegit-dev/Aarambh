import "server-only";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { applications, clients } from "@/db/schema";
import { createAccessLink, generateClientPassword, hashPassword } from "@/lib/auth";
import { formatINR } from "@/lib/money";
import { audit, type Actor } from "./audit";
import { changeStage, feeSplitFor, getApplicationWithClient } from "./applications";
import { ensureActivePayment } from "./payments";
import { sendWhatsApp } from "./whatsapp";

// Name application, as agreed: CS files the name after the booking payment.
// If MCA rejects it, CS marks it rejected → the client gets a WhatsApp → the client suggests new
// names in the portal → CS sees them and applies again. On approval the client's login is created,
// the portal stays locked, and the 50% payment is requested.

export const proposedNamesSchema = z
  .array(z.string().trim().min(3, "Each name needs at least 3 characters").max(150))
  .min(1, "Suggest at least one name")
  .max(4);

export async function markNameApplied(applicationId: string, actor: Actor) {
  await changeStage(applicationId, "NAME_PENDING", "NAME_APPLIED", actor);
}

export async function rejectName(applicationId: string, reason: string, actor: Actor) {
  const note = reason.trim().slice(0, 500);
  const app = await changeStage(applicationId, "NAME_APPLIED", "NAME_REJECTED", actor, { nameNote: note || null });
  const { client } = await getApplicationWithClient(applicationId);
  await sendWhatsApp({
    template: "nameRejected",
    phone: client.phone,
    userName: client.name,
    params: [client.name, note || "MCA did not approve the proposed name", await createAccessLink(app.id)],
    applicationId,
  });
}

export async function submitNewNames(applicationId: string, names: string[], actor: Actor) {
  const parsed = proposedNamesSchema.parse(names);
  await changeStage(applicationId, "NAME_REJECTED", "NAME_PENDING", actor, {
    proposedNames: parsed,
    nameAttempts: sql`${applications.nameAttempts} + 1`,
  });
  await audit(applicationId, actor, "name.resubmitted", { names: parsed });
}

/** Approves the name, creates the client's login, keeps the portal locked and requests 50%. */
export async function approveName(applicationId: string, approvedName: string, actor: Actor) {
  const name = approvedName.trim().toUpperCase().slice(0, 150);
  if (name.length < 3) throw new Error("Enter the approved name");
  await changeStage(applicationId, "NAME_APPLIED", "ADVANCE_PENDING", actor, {
    approvedName: name,
    nameNote: null,
    reminderStatus: "STOPPED",
    nextReminderAt: null,
  });
  const { app, client } = await getApplicationWithClient(applicationId);

  // New password every time a name is approved: it is only ever sent on WhatsApp, never stored in plain text.
  const password = generateClientPassword();
  await getDb()
    .update(clients)
    .set({ passwordHash: await hashPassword(password), failedLogins: 0, lockedUntil: null })
    .where(eq(clients.id, client.id));
  await audit(applicationId, actor, "client.credentials_created", { loginId: client.phone });

  const portalLink = await createAccessLink(app.id);
  // If the payment link can't be made right now, the portal link still works: the locked
  // page creates a fresh link (or shows the UPI QR) when the client opens it.
  let payLink = portalLink;
  try {
    const active = await ensureActivePayment(applicationId, "ADVANCE", { notifyOnReissue: false });
    if (active && "request" in active) payLink = active.request.shortUrl!;
  } catch (e) {
    await audit(applicationId, actor, "payment.link_failed", { kind: "ADVANCE", error: e instanceof Error ? e.message : String(e) });
  }
  const amount = formatINR(feeSplitFor(app).advance);
  await sendWhatsApp({
    template: "advanceRequest",
    phone: client.phone,
    userName: client.name,
    params: [client.name, name, amount, payLink, client.phone, password, portalLink],
    applicationId,
  });
}

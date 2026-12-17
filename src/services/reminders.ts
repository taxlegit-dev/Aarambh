import "server-only";
import { and, eq, inArray, isNotNull, lte } from "drizzle-orm";
import { getDb } from "@/db";
import { applications, documentItems, persons, type Application } from "@/db/schema";
import { DOC_INFO, isPendingStatus } from "@/domain/checklist";
import {
  isQuietHours,
  MAX_BOOKING_FOLLOWUPS,
  MAX_DOC_REMINDERS,
  nextBookingFollowupAt,
  nextDocReminderAt,
  outsideQuietHours,
} from "@/domain/reminders";
import { createAccessLink } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import { formatINR } from "@/lib/money";
import { audit, SYSTEM } from "./audit";
import { getApplicationWithClient, recountPending } from "./applications";
import { ensureActivePayment, payUrl } from "./payments";
import { sendWhatsApp } from "./whatsapp";

const DAY = 86_400_000;
const CLAIM_MS = 10 * 60 * 1000;

export type ReminderRunSummary = { checked: number; sent: number; escalated: number; stopped: number; deferred: number; errors: number };

/**
 * Runs every 30 minutes (cron). Two kinds of reminder:
 *  - booking payment: up to 3 daily WhatsApp follow-ups, then CS/sales is asked to call
 *  - documents: day 1, 2, 4, 7 after unlock (or after a CS return), then CS is asked to call
 * Each message is built from fresh data, so nothing already uploaded or paid is ever asked for.
 */
export async function runReminders(now = new Date()): Promise<ReminderRunSummary> {
  const db = getDb();
  const summary: ReminderRunSummary = { checked: 0, sent: 0, escalated: 0, stopped: 0, deferred: 0, errors: 0 };
  const due = await db
    .select()
    .from(applications)
    .where(
      and(
        eq(applications.reminderStatus, "ACTIVE"),
        isNotNull(applications.nextReminderAt),
        lte(applications.nextReminderAt, now),
        inArray(applications.stage, ["BOOKING_PENDING", "ONBOARDING"]),
      ),
    )
    .limit(200);

  for (const app of due) {
    summary.checked++;
    // Claim the row so two overlapping runs never send the same reminder twice.
    const [claimed] = await db
      .update(applications)
      .set({ nextReminderAt: new Date(now.getTime() + CLAIM_MS) })
      .where(and(eq(applications.id, app.id), eq(applications.nextReminderAt, app.nextReminderAt!)))
      .returning({ id: applications.id });
    if (!claimed) continue;

    try {
      if (isQuietHours(now)) {
        await db.update(applications).set({ nextReminderAt: outsideQuietHours(now) }).where(eq(applications.id, app.id));
        summary.deferred++;
        continue;
      }
      const r = app.stage === "BOOKING_PENDING" ? await bookingFollowup(app, now) : await documentReminder(app, now);
      summary[r]++;
    } catch (e) {
      summary.errors++;
      // Try again in an hour rather than losing the reminder.
      await db.update(applications).set({ nextReminderAt: new Date(now.getTime() + 3_600_000) }).where(eq(applications.id, app.id));
      await audit(app.id, SYSTEM, "reminder.error", { error: e instanceof Error ? e.message : String(e) });
    }
  }
  return summary;
}

type Outcome = "sent" | "escalated" | "stopped";

/** The client replied STOP on WhatsApp: no automatic messages; CS calls instead. */
async function optedOut(app: Application, now: Date): Promise<Outcome> {
  await getDb()
    .update(applications)
    .set({ reminderStatus: "PAUSED", needsCall: true, nextReminderAt: null })
    .where(eq(applications.id, app.id));
  await audit(app.id, SYSTEM, "reminder.skipped_opted_out", { at: now.toISOString() });
  return "stopped";
}

async function escalate(app: Application, now: Date, why: string): Promise<Outcome> {
  await getDb()
    .update(applications)
    .set({ reminderStatus: "ESCALATED", needsCall: true, nextReminderAt: null })
    .where(eq(applications.id, app.id));
  await audit(app.id, SYSTEM, "reminder.escalated", { why, at: now.toISOString() });
  return "escalated";
}

async function bookingFollowup(app: Application, now: Date): Promise<Outcome> {
  if (app.paymentFollowups >= MAX_BOOKING_FOLLOWUPS) return escalate(app, now, "booking_unpaid_after_followups");
  const { client } = await getApplicationWithClient(app.id);
  if (client.whatsappOptOutAt) return optedOut(app, now);
  const active = await ensureActivePayment(app.id, "BOOKING");
  if ("paid" in active) {
    await getDb().update(applications).set({ reminderStatus: "STOPPED", nextReminderAt: null }).where(eq(applications.id, app.id));
    return "stopped";
  }
  await sendWhatsApp({
    template: "bookingFollowup",
    phone: client.phone,
    userName: client.name,
    params: [client.name, formatINR(active.request.amount), payUrl(app.id, "BOOKING")],
    applicationId: app.id,
  });
  const sent = app.paymentFollowups + 1;
  await getDb()
    .update(applications)
    .set({
      paymentFollowups: sent,
      // after the last follow-up, check once more a day later and then ask for a call
      nextReminderAt: nextBookingFollowupAt(sent, now) ?? outsideQuietHours(new Date(now.getTime() + DAY)),
    })
    .where(eq(applications.id, app.id));
  await audit(app.id, SYSTEM, "reminder.booking_sent", { number: sent });
  return "sent";
}

async function documentReminder(app: Application, now: Date): Promise<Outcome> {
  const pending = await recountPending(app.id);
  if (pending === 0) {
    await getDb().update(applications).set({ reminderStatus: "STOPPED", nextReminderAt: null }).where(eq(applications.id, app.id));
    return "stopped";
  }
  if (app.reminderCount >= MAX_DOC_REMINDERS) return escalate(app, now, "documents_pending_after_reminders");

  const db = getDb();
  const [{ client }, items, people] = await Promise.all([
    getApplicationWithClient(app.id),
    db.select().from(documentItems).where(eq(documentItems.applicationId, app.id)),
    db.select().from(persons).where(eq(persons.applicationId, app.id)),
  ]);
  if (client.whatsappOptOutAt) return optedOut(app, now);
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  const missing = items
    .filter((i) => isPendingStatus(i.status))
    .map((i) => DOC_INFO[i.type].label + (app.directorsCount > 1 && i.personId ? ` (${nameOf.get(i.personId)})` : ""));
  const list = missing.length > 6 ? `${missing.slice(0, 6).join(", ")} and ${missing.length - 6} more` : missing.join(", ");

  await sendWhatsApp({
    template: "docsPending",
    phone: client.phone,
    userName: client.name,
    params: [client.name, String(missing.length), list, await createAccessLink(app.id)],
    applicationId: app.id,
  });
  const sent = app.reminderCount + 1;
  const anchor = app.reminderAnchorAt ?? now;
  await db
    .update(applications)
    .set({ reminderCount: sent, nextReminderAt: nextDocReminderAt(sent, anchor) ?? outsideQuietHours(new Date(now.getTime() + DAY)) })
    .where(eq(applications.id, app.id));
  await audit(app.id, SYSTEM, "reminder.documents_sent", { number: sent, missing: missing.length });
  return "sent";
}

/** CS: pause, resume or send a reminder now. */
export async function setReminderState(applicationId: string, action: "PAUSE" | "RESUME", staffId: string) {
  const now = new Date();
  const { app } = await getApplicationWithClient(applicationId);
  if (action === "PAUSE") {
    await getDb().update(applications).set({ reminderStatus: "PAUSED" }).where(eq(applications.id, applicationId));
  } else {
    const remindable = app.stage === "BOOKING_PENDING" || app.stage === "ONBOARDING";
    const next = remindable ? outsideQuietHours(new Date(now.getTime() + 3_600_000)) : null;
    await getDb()
      .update(applications)
      .set({ reminderStatus: next ? "ACTIVE" : "STOPPED", nextReminderAt: next, needsCall: false })
      .where(eq(applications.id, applicationId));
  }
  await audit(applicationId, { type: "STAFF", id: staffId }, `reminder.${action.toLowerCase()}`);
}

export async function sendReminderNow(applicationId: string, staffId: string) {
  const { app, client } = await getApplicationWithClient(applicationId);
  if (app.stage !== "BOOKING_PENDING" && app.stage !== "ONBOARDING") {
    throw new AppError("Reminders are only sent while the booking payment or documents are pending.", 409, "WRONG_STAGE");
  }
  if (client.whatsappOptOutAt) throw new AppError("The client replied STOP on WhatsApp, so no reminders are sent. Please call them.", 409, "OPTED_OUT");
  // A manual send never escalates: cap the counters so one more message always goes out.
  const r =
    app.stage === "BOOKING_PENDING"
      ? await bookingFollowup({ ...app, paymentFollowups: Math.min(app.paymentFollowups, MAX_BOOKING_FOLLOWUPS - 1) }, new Date())
      : await documentReminder({ ...app, reminderCount: Math.min(app.reminderCount, MAX_DOC_REMINDERS - 1) }, new Date());
  await audit(applicationId, { type: "STAFF", id: staffId }, "reminder.sent_now", { result: r });
}

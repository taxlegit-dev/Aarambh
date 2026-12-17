import "server-only";
import { and, desc, eq, notInArray } from "drizzle-orm";
import { getDb } from "@/db";
import { applications, clients, messageLogs } from "@/db/schema";
import { optCommand, shouldReplaceStatus, type InboundEvent, type StatusEvent, type WhatsAppEvents } from "@/domain/whatsapp-events";
import { audit, SYSTEM } from "./audit";

export type InboundSummary = { statuses: number; failed: number; replies: number; optedOut: number; optedIn: number; unmatched: number };

/** Applies delivery reports and client replies from the WhatsApp webhook. */
export async function applyWhatsAppEvents(events: WhatsAppEvents): Promise<InboundSummary> {
  const s: InboundSummary = { statuses: 0, failed: 0, replies: 0, optedOut: 0, optedIn: 0, unmatched: 0 };
  for (const e of events.statuses) {
    const r = await applyStatus(e);
    if (r === "unmatched") s.unmatched++;
    else if (r === "updated") {
      s.statuses++;
      if (e.status === "failed") s.failed++;
    }
  }
  for (const m of events.inbound) {
    const r = await applyInbound(m);
    if (r === "unmatched") s.unmatched++;
    else s[r]++;
  }
  return s;
}

async function applyStatus(e: StatusEvent): Promise<"updated" | "unchanged" | "unmatched"> {
  const db = getDb();
  const rows = await db.select().from(messageLogs).where(eq(messageLogs.providerMessageId, e.messageId)).limit(5);
  if (!rows.length) return "unmatched";
  let changed = false;
  for (const row of rows) {
    if (!shouldReplaceStatus(row.deliveryStatus, e.status)) continue;
    await db
      .update(messageLogs)
      .set({ deliveryStatus: e.status, deliveryUpdatedAt: new Date(), ...(e.status === "failed" ? { error: e.error ?? "Not delivered" } : {}) })
      .where(eq(messageLogs.id, row.id));
    changed = true;
    if (e.status === "failed" && row.applicationId) {
      await audit(row.applicationId, SYSTEM, "whatsapp.delivery_failed", { template: row.template, error: e.error });
    }
  }
  return changed ? "updated" : "unchanged";
}

async function applyInbound(m: InboundEvent): Promise<"replies" | "optedOut" | "optedIn" | "unmatched"> {
  const db = getDb();
  const [client] = await db.select().from(clients).where(eq(clients.phone, m.phone)).limit(1);
  if (!client) return "unmatched";
  const open = await db
    .select()
    .from(applications)
    .where(and(eq(applications.clientId, client.id), notInArray(applications.stage, ["COMPLETED", "CANCELLED"])))
    .orderBy(desc(applications.createdAt));
  const latest = open[0] ?? (await db.select().from(applications).where(eq(applications.clientId, client.id)).orderBy(desc(applications.createdAt)).limit(1))[0];
  const actor = { type: "CLIENT" as const, id: client.id };

  const cmd = optCommand(m.text);
  if (cmd === "STOP") {
    await db.update(clients).set({ whatsappOptOutAt: new Date() }).where(eq(clients.id, client.id));
    for (const app of open) {
      // Automatic reminders stop; CS is asked to call instead.
      await db
        .update(applications)
        .set({ needsCall: true, ...(app.reminderStatus === "ACTIVE" ? { reminderStatus: "PAUSED" as const } : {}) })
        .where(eq(applications.id, app.id));
      await audit(app.id, actor, "whatsapp.opted_out", { text: m.text.slice(0, 100) });
    }
    return "optedOut";
  }
  if (cmd === "START") {
    await db.update(clients).set({ whatsappOptOutAt: null }).where(eq(clients.id, client.id));
    for (const app of open) await audit(app.id, actor, "whatsapp.opted_in", { note: "Resume reminders from the application page if needed." });
    return "optedIn";
  }
  if (latest) await audit(latest.id, actor, "whatsapp.reply", { text: m.text.slice(0, 500) });
  return "replies";
}

import "server-only";
import { getDb } from "@/db";
import { auditLogs } from "@/db/schema";

export type Actor =
  | { type: "SYSTEM" }
  | { type: "CLIENT"; id: string }
  | { type: "STAFF"; id: string }
  | { type: "ZOHO" }
  | { type: "RAZORPAY" };

export const SYSTEM: Actor = { type: "SYSTEM" };

export async function audit(applicationId: string | null, actor: Actor, action: string, data?: Record<string, unknown>) {
  await getDb()
    .insert(auditLogs)
    .values({
      applicationId,
      actorType: actor.type,
      actorId: "id" in actor ? actor.id : null,
      action,
      data: data ?? null,
    });
}

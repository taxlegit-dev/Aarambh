import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { webhookEvents } from "@/db/schema";

/**
 * Records an incoming webhook once. Returns false when the same event was already
 * processed (providers retry), so the caller can answer 200 without doing it twice.
 */
export async function claimEvent(source: string, externalId: string, payload: unknown): Promise<{ fresh: boolean; id: string }> {
  const db = getDb();
  const inserted = await db.insert(webhookEvents).values({ source, externalId, payload: payload as object }).onConflictDoNothing().returning({ id: webhookEvents.id });
  if (inserted[0]) return { fresh: true, id: inserted[0].id };
  const [existing] = await db.select().from(webhookEvents).where(and(eq(webhookEvents.source, source), eq(webhookEvents.externalId, externalId)));
  // Not processed yet (earlier attempt failed) → allow a retry
  return { fresh: !existing?.processedAt, id: existing!.id };
}

export async function finishEvent(id: string, error?: string) {
  await getDb()
    .update(webhookEvents)
    .set({ processedAt: error ? null : new Date(), error: error ?? null })
    .where(eq(webhookEvents.id, id));
}

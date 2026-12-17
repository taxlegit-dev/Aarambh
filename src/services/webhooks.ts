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

/**
 * Marks an event done. With an error it stays open so the provider's retry runs it again,
 * unless `retryable` is false (a permanent problem that a retry can't fix).
 */
export async function finishEvent(id: string, error?: string, retryable = true) {
  await getDb()
    .update(webhookEvents)
    .set({ processedAt: error && retryable ? null : new Date(), error: error ?? null })
    .where(eq(webhookEvents.id, id));
}

/**
 * Keeps a webhook we refused because its body was wrong (missing field, bad number…), so the
 * problem shows in Settings → Recent webhook problems instead of only in the sender's log.
 */
export async function recordRejectedEvent(source: string, payload: unknown, error: string) {
  await getDb()
    .insert(webhookEvents)
    .values({ source, externalId: `rejected:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`, payload: (payload ?? {}) as object, processedAt: new Date(), error: error.slice(0, 500) })
    .catch(() => undefined);
}

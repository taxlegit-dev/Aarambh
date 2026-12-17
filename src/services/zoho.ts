import "server-only";
import { and, asc, eq, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/db";
import { crmOutbox } from "@/db/schema";
import { env } from "@/lib/env";
import { audit, SYSTEM } from "./audit";

// Writes status back to the Zoho CRM deal. Optional: does nothing until the
// ZOHO_CLIENT_ID / ZOHO_CLIENT_SECRET / ZOHO_REFRESH_TOKEN settings are filled in.
//
// Every update goes through the crm_outbox table: it is written together with the change it
// describes (inside the same transaction when there is one), sent straight after, and retried by
// the 30-minute cron job with back-off until Zoho accepts it. A Zoho outage never blocks the client.

let token: { value: string; expiresAt: number } | null = null;

/** Gives up after this many failed attempts (about 2 days with the back-off below); CS sees it in Settings. */
export const ZOHO_MAX_ATTEMPTS = 10;
const BACKOFF_MIN = [5, 15, 30, 60, 120, 240, 480, 720, 720, 720];

export function zohoConfigured(): boolean {
  const e = env();
  return Boolean(e.ZOHO_CLIENT_ID && e.ZOHO_CLIENT_SECRET && e.ZOHO_REFRESH_TOKEN);
}

export const zohoFields = () => {
  const e = env();
  return {
    stage: e.ZOHO_FIELD_STAGE,
    BOOKING: e.ZOHO_FIELD_BOOKING,
    ADVANCE: e.ZOHO_FIELD_ADVANCE,
    FINAL: e.ZOHO_FIELD_FINAL,
    docsPending: e.ZOHO_FIELD_DOCS_PENDING,
  };
};

async function accessToken(): Promise<string> {
  if (token && token.expiresAt > Date.now() + 60_000) return token.value;
  const e = env();
  const params = new URLSearchParams({
    refresh_token: e.ZOHO_REFRESH_TOKEN!,
    client_id: e.ZOHO_CLIENT_ID!,
    client_secret: e.ZOHO_CLIENT_SECRET!,
    grant_type: "refresh_token",
  });
  const res = await fetch(`${e.ZOHO_ACCOUNTS_URL}/oauth/v2/token`, { method: "POST", body: params, signal: AbortSignal.timeout(10_000) });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!data.access_token) throw new Error(`Zoho token refresh failed: ${data.error ?? `HTTP ${res.status}`}`);
  token = { value: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
  return token.value;
}

async function zohoFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${env().ZOHO_API_URL}${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Zoho-oauthtoken ${await accessToken()}` },
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (res.status === 401) token = null; // expired or revoked: refresh on the next call
  return res;
}

/** One PUT to the deal. Zoho can answer 200/202 and still reject a field, so the per-record code is checked. */
async function putDeal(dealId: string, fields: Record<string, string | number>): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await zohoFetch(`/crm/v6/Deals/${encodeURIComponent(dealId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: [fields] }),
    });
    const text = await res.text();
    let body: { data?: { code?: string; message?: string; details?: unknown }[]; code?: string; message?: string } = {};
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    const rec = body.data?.[0];
    if (res.ok && (!rec || rec.code === "SUCCESS")) return { ok: true };
    const detail = rec ? `${rec.code}: ${rec.message ?? ""} ${JSON.stringify(rec.details ?? {})}` : `${body.code ?? ""} ${body.message ?? text.slice(0, 200)}`;
    return { ok: false, error: `HTTP ${res.status} ${detail}`.trim().slice(0, 500) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Queues fields to write to the deal. Pass the transaction as `exec` so the update is saved
 * together with the change it describes. Call flushZohoOutbox() after the commit to send it.
 */
export async function queueZohoUpdate(
  applicationId: string,
  dealId: string | null | undefined,
  fields: Record<string, string | number>,
  exec: DbOrTx = getDb(),
): Promise<boolean> {
  if (!dealId || !zohoConfigured() || Object.keys(fields).length === 0) return false;
  await exec.insert(crmOutbox).values({ applicationId, dealId, fields });
  return true;
}

export type ZohoFlushSummary = { deals: number; sent: number; failed: number };

/**
 * Sends queued updates. All waiting updates of one deal are merged in order (newest value wins)
 * into one PUT, so a retried old update can never overwrite a newer one.
 */
export async function flushZohoOutbox(opts: { applicationId?: string; limit?: number } = {}): Promise<ZohoFlushSummary> {
  const summary: ZohoFlushSummary = { deals: 0, sent: 0, failed: 0 };
  if (!zohoConfigured()) return summary;
  const db = getDb();
  const now = new Date();
  const open = and(isNull(crmOutbox.doneAt), lt(crmOutbox.attempts, ZOHO_MAX_ATTEMPTS));
  const due = await db
    .selectDistinct({ applicationId: crmOutbox.applicationId })
    .from(crmOutbox)
    .where(and(open, lte(crmOutbox.nextAttemptAt, now), opts.applicationId ? eq(crmOutbox.applicationId, opts.applicationId) : undefined))
    .limit(opts.limit ?? 50);

  for (const { applicationId } of due) {
    const rows = await db.select().from(crmOutbox).where(and(open, eq(crmOutbox.applicationId, applicationId))).orderBy(asc(crmOutbox.createdAt));
    if (!rows.length) continue;
    summary.deals++;
    const ids = rows.map((r) => r.id);
    const merged = Object.assign({}, ...rows.map((r) => r.fields)) as Record<string, string | number>;
    const result = await putDeal(rows[rows.length - 1]!.dealId, merged);
    if (result.ok) {
      await db.update(crmOutbox).set({ doneAt: new Date(), lastError: null }).where(inArray(crmOutbox.id, ids));
      summary.sent += rows.length;
      continue;
    }
    summary.failed += rows.length;
    const attempts = Math.max(...rows.map((r) => r.attempts)) + 1;
    const wait = BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)]!;
    await db
      .update(crmOutbox)
      .set({ attempts, lastError: result.error, nextAttemptAt: new Date(Date.now() + wait * 60_000) })
      .where(inArray(crmOutbox.id, ids));
    console.warn("[zoho] update failed", applicationId, result.error);
    if (attempts >= ZOHO_MAX_ATTEMPTS) await audit(applicationId, SYSTEM, "zoho.update_gave_up", { error: result.error, fields: merged });
  }
  return summary;
}

/** Admin: put updates Zoho gave up on back in the queue (after fixing the cause) and send everything now. */
export async function retryZohoOutbox(): Promise<ZohoFlushSummary> {
  await getDb()
    .update(crmOutbox)
    .set({ attempts: 0, nextAttemptAt: new Date() })
    .where(isNull(crmOutbox.doneAt));
  return flushZohoOutbox({ limit: 200 });
}

export async function zohoOutboxCounts() {
  const [row] = await getDb()
    .select({
      waiting: sql<number>`count(*) filter (where ${crmOutbox.doneAt} is null and ${crmOutbox.attempts} < ${ZOHO_MAX_ATTEMPTS})`.mapWith(Number),
      retrying: sql<number>`count(*) filter (where ${crmOutbox.doneAt} is null and ${crmOutbox.attempts} > 0 and ${crmOutbox.attempts} < ${ZOHO_MAX_ATTEMPTS})`.mapWith(Number),
      gaveUp: sql<number>`count(*) filter (where ${crmOutbox.doneAt} is null and ${crmOutbox.attempts} >= ${ZOHO_MAX_ATTEMPTS})`.mapWith(Number),
      sent24h: sql<number>`count(*) filter (where ${crmOutbox.doneAt} > now() - interval '24 hours')`.mapWith(Number),
    })
    .from(crmOutbox);
  return row ?? { waiting: 0, retrying: 0, gaveUp: 0, sent24h: 0 };
}

export type ZohoCheck = { ok: boolean; lines: { ok: boolean; text: string }[] };

/**
 * Admin "Test Zoho connection": refreshes the token, checks that every ZOHO_FIELD_* exists on
 * Deals (the most common setup mistake), and optionally reads one deal. Writes nothing.
 */
export async function testZohoConnection(dealId?: string): Promise<ZohoCheck> {
  const lines: ZohoCheck["lines"] = [];
  const add = (ok: boolean, text: string) => lines.push({ ok, text });
  if (!zohoConfigured()) {
    add(false, "ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET and ZOHO_REFRESH_TOKEN are not all set.");
    return { ok: false, lines };
  }
  try {
    token = null;
    await accessToken();
    add(true, `Signed in to Zoho (${env().ZOHO_ACCOUNTS_URL}).`);
  } catch (e) {
    add(false, e instanceof Error ? e.message : String(e));
    return { ok: false, lines };
  }

  try {
    const res = await zohoFetch("/crm/v6/settings/fields?module=Deals");
    const body = (await res.json().catch(() => ({}))) as { fields?: { api_name: string; data_type: string }[]; code?: string; message?: string };
    if (!res.ok || !body.fields) {
      add(false, `Couldn't read the Deals fields (HTTP ${res.status} ${body.code ?? ""}). The refresh token needs the ZohoCRM.settings.fields.READ scope for this check.`);
    } else {
      const byName = new Map(body.fields.map((f) => [f.api_name, f.data_type]));
      for (const [key, apiName] of Object.entries(zohoFields())) {
        const type = byName.get(apiName);
        add(Boolean(type), type ? `Field ${apiName} (${key}) found, type ${type}.` : `Field ${apiName} (${key}) does not exist on Deals. Create it or change ZOHO_FIELD_${key === "docsPending" ? "DOCS_PENDING" : key.toUpperCase()}.`);
      }
    }
  } catch (e) {
    add(false, `Couldn't read the Deals fields: ${e instanceof Error ? e.message : String(e)}`);
  }

  if (dealId) {
    try {
      const res = await zohoFetch(`/crm/v6/Deals/${encodeURIComponent(dealId)}`);
      const body = (await res.json().catch(() => ({}))) as { data?: { Deal_Name?: string }[]; code?: string };
      if (res.ok && body.data?.[0]) add(true, `Deal ${dealId} found: "${body.data[0].Deal_Name ?? "(no name)"}".`);
      else add(false, `Deal ${dealId} not found (HTTP ${res.status} ${body.code ?? ""}).`);
    } catch (e) {
      add(false, `Couldn't read deal ${dealId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { ok: lines.every((l) => l.ok), lines };
}

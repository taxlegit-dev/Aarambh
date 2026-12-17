import { and, eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as dealCreated } from "@/app/api/integrations/zoho/deal-created/route";
import { POST as paymentConfirmed } from "@/app/api/integrations/zoho/payment-confirmed/route";
import { POST as whatsappHook } from "@/app/api/webhooks/whatsapp/route";
import { applications, auditLogs, clients, crmOutbox, messageLogs, webhookEvents } from "@/db/schema";
import { resetEnvCache } from "@/lib/env";
import { changeStage } from "@/services/applications";
import { confirmPayment } from "@/services/payments";
import { runReminders } from "@/services/reminders";
import { flushZohoOutbox, ZOHO_MAX_ATTEMPTS } from "@/services/zoho";
import { freshDb } from "../support/db";

const ZOHO_SECRET = "zoho-webhook-secret-123";
const WA_SECRET = "whatsapp-webhook-secret-123";

// ---- Fake Zoho + SmartPing ------------------------------------------------------------------------
let zohoPuts: { dealId: string; fields: Record<string, unknown> }[];
let zohoDown: boolean;
let zohoRejectField: string | null;
let waSeq = 0;

function fakeFetch(url: string | URL, init?: RequestInit): Promise<Response> {
  const u = String(url);
  const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
  if (u.endsWith("/oauth/v2/token")) return json({ access_token: "zoho_at", expires_in: 3600 });
  const put = /\/crm\/v6\/Deals\/([^/?]+)$/.exec(u);
  if (put && init?.method === "PUT") {
    if (zohoDown) return json({ code: "INTERNAL_ERROR" }, 500);
    const fields = (JSON.parse(String(init.body)) as { data: Record<string, unknown>[] }).data[0]!;
    if (zohoRejectField && zohoRejectField in fields) return json({ data: [{ code: "INVALID_DATA", message: "invalid field", details: { api_name: zohoRejectField } }] }, 202);
    zohoPuts.push({ dealId: decodeURIComponent(put[1]!), fields });
    return json({ data: [{ code: "SUCCESS" }] });
  }
  if (u.includes("rmlconnect")) return json({ messages: [{ id: `wamid.${++waSeq}` }] });
  return json({});
}

let db: Awaited<ReturnType<typeof freshDb>>;

beforeEach(async () => {
  db = await freshDb();
  zohoPuts = [];
  zohoDown = false;
  zohoRejectField = null;
  waSeq = 0;
  Object.assign(process.env, {
    ZOHO_WEBHOOK_SECRET: ZOHO_SECRET,
    ZOHO_CLIENT_ID: "cid",
    ZOHO_CLIENT_SECRET: "csecret",
    ZOHO_REFRESH_TOKEN: "rtoken",
    SMARTPING_AUTH_KEY: "sp_key",
    SMARTPING_WEBHOOK_SECRET: WA_SECRET,
  });
  resetEnvCache();
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ["ZOHO_WEBHOOK_SECRET", "ZOHO_CLIENT_ID", "ZOHO_CLIENT_SECRET", "ZOHO_REFRESH_TOKEN", "SMARTPING_AUTH_KEY", "SMARTPING_WEBHOOK_SECRET"]) delete process.env[k];
  resetEnvCache();
});

function zohoRequest(path: string, body: string, opts: { type?: string; secret?: string | null; query?: string } = {}) {
  const headers: Record<string, string> = { "content-type": opts.type ?? "application/json" };
  if (opts.secret !== null && !opts.query) headers["x-webhook-secret"] = opts.secret ?? ZOHO_SECRET;
  return new Request(`http://localhost${path}${opts.query ?? ""}`, { method: "POST", body, headers });
}

async function createDeal(extra: Record<string, string> = {}) {
  const form = new URLSearchParams({
    dealId: "5512000000123",
    clientName: "Rahul Sharma",
    phone: "+91 88607-25996",
    email: "",
    companyType: "Private Limited",
    state: "Delhi",
    proposedNames: "Sharma Tech; Sharma Labs",
    totalFee: "15,000.00",
    directorsCount: "",
    ...extra,
  });
  const res = await dealCreated(zohoRequest("/api/integrations/zoho/deal-created", form.toString(), { type: "application/x-www-form-urlencoded" }));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const appRow = async () => (await db.select().from(applications))[0]!;

describe("Zoho webhooks accept what Zoho really sends", () => {
  it("form data with text numbers, +91 phone, empty fields → application created and stage written to the deal", async () => {
    const r = await createDeal();
    expect(r.status).toBe(200);
    const app = await appRow();
    expect(app).toMatchObject({ zohoDealId: "5512000000123", directorsCount: 1, totalFee: 1_500_000, proposedNames: ["Sharma Tech", "Sharma Labs"] });
    expect(zohoPuts[0]).toEqual({ dealId: "5512000000123", fields: { Aarambh_Stage: "Booking payment pending" } });
  });

  it("secret as a URL parameter works; a wrong or missing secret is refused", async () => {
    const body = JSON.stringify({ dealId: "1", kind: "booking" });
    expect((await paymentConfirmed(zohoRequest("/api/integrations/zoho/payment-confirmed", body, { secret: "wrong" }))).status).toBe(401);
    expect((await paymentConfirmed(zohoRequest("/api/integrations/zoho/payment-confirmed", body, { secret: null }))).status).toBe(401);
    // Right secret in the URL: gets past auth (404 because the deal is unknown)
    expect((await paymentConfirmed(zohoRequest("/api/integrations/zoho/payment-confirmed", body, { query: `?secret=${ZOHO_SECRET}` }))).status).toBe(404);
  });

  it("a body with a missing field is refused with a readable error and kept for Settings", async () => {
    const r = await createDeal({ phone: "" });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toContain("phone");
    const [kept] = await db.select().from(webhookEvents).where(eq(webhookEvents.source, "zoho.deal_created"));
    expect(kept!.error).toContain("phone");
  });

  it("payment confirmed by Zoho moves the workflow on but isn't written back to Zoho (no loop)", async () => {
    await createDeal();
    zohoPuts = [];
    const res = await paymentConfirmed(zohoRequest("/api/integrations/zoho/payment-confirmed", JSON.stringify({ dealId: "5512000000123", kind: "Booking", reference: "UTR1" })));
    expect(res.status).toBe(200);
    expect((await appRow()).stage).toBe("NAME_PENDING");
    expect(zohoPuts.flatMap((p) => Object.keys(p.fields))).toEqual(["Aarambh_Stage"]);
  });
});

describe("Zoho write-back: outbox with retries", () => {
  it("a payment recorded by CS writes Paid and the new stage, in one PUT", async () => {
    await createDeal();
    zohoPuts = [];
    const app = await appRow();
    await confirmPayment({ applicationId: app.id, kind: "BOOKING", method: "MANUAL", actor: { type: "STAFF", id: "s1" }, manualReference: "UTR9" });
    expect(zohoPuts).toEqual([{ dealId: "5512000000123", fields: { Aarambh_Stage: "Name application to file", Booking_Payment: "Paid" } }]);
  });

  it("Zoho down: the update waits, the cron sends it later, and newer values win", async () => {
    await createDeal();
    const app = await appRow();
    zohoDown = true;
    zohoPuts = [];
    await confirmPayment({ applicationId: app.id, kind: "BOOKING", method: "MANUAL", actor: { type: "STAFF", id: "s1" } });
    await changeStage(app.id, "NAME_PENDING", "NAME_APPLIED", { type: "STAFF", id: "s1" });
    expect(zohoPuts).toEqual([]);
    const waiting = await db.select().from(crmOutbox).where(eq(crmOutbox.applicationId, app.id));
    expect(waiting.filter((r) => !r.doneAt).length).toBe(3); // payment field + two stage changes

    zohoDown = false;
    await db.update(crmOutbox).set({ nextAttemptAt: new Date(Date.now() - 1000) }); // back-off has passed
    const r = await flushZohoOutbox();
    expect(r).toMatchObject({ deals: 1, failed: 0 });
    expect(zohoPuts).toEqual([{ dealId: "5512000000123", fields: { Aarambh_Stage: "Name applied (MCA)", Booking_Payment: "Paid" } }]);
    expect((await db.select().from(crmOutbox).where(and(eq(crmOutbox.applicationId, app.id)))).every((r) => r.doneAt)).toBe(true);
  });

  it("a field Zoho rejects is retried, then given up with an audit entry", async () => {
    await createDeal();
    const app = await appRow();
    zohoRejectField = "Aarambh_Stage";
    await changeStage(app.id, "BOOKING_PENDING", "CANCELLED", { type: "STAFF", id: "s1" });
    for (let i = 0; i < ZOHO_MAX_ATTEMPTS; i++) {
      await db.update(crmOutbox).set({ nextAttemptAt: new Date(Date.now() - 1000) });
      await flushZohoOutbox();
    }
    const [row] = await db.select().from(crmOutbox).where(and(eq(crmOutbox.applicationId, app.id), isNull(crmOutbox.doneAt)));
    expect(row!.attempts).toBe(ZOHO_MAX_ATTEMPTS);
    expect(row!.lastError).toContain("INVALID_DATA");
    const gaveUp = await db.select().from(auditLogs).where(eq(auditLogs.action, "zoho.update_gave_up"));
    expect(gaveUp.length).toBe(1);
  });
});

describe("WhatsApp delivery reports and replies", () => {
  function hook(body: unknown, secret: string | null = WA_SECRET) {
    const q = secret === null ? "" : `?secret=${secret}`;
    return whatsappHook(new Request(`http://localhost/api/webhooks/whatsapp${q}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
  }
  const meta = (value: unknown) => ({ entry: [{ changes: [{ value }] }] });

  it("needs the secret", async () => {
    expect((await hook({}, null)).status).toBe(401);
    expect((await hook({}, "wrong-secret-0000")).status).toBe(401);
  });

  it("stores SmartPing's message id and applies delivered/read/failed in order", async () => {
    await createDeal();
    const [msg] = await db.select().from(messageLogs);
    expect(msg!.providerMessageId).toBe("wamid.1");
    await hook(meta({ statuses: [{ id: "wamid.1", status: "read", recipient_id: "918860725996" }] }));
    await hook(meta({ statuses: [{ id: "wamid.1", status: "delivered", recipient_id: "918860725996" }] })); // late, ignored
    expect((await db.select().from(messageLogs))[0]!.deliveryStatus).toBe("read");
  });

  it("a failed delivery is recorded on the message and in the application's activity", async () => {
    await createDeal();
    await hook({ message_id: "wamid.1", status: "failed", error: "Recipient not on WhatsApp" });
    const [msg] = await db.select().from(messageLogs);
    expect(msg).toMatchObject({ deliveryStatus: "failed", error: "Recipient not on WhatsApp" });
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "whatsapp.delivery_failed"))).length).toBe(1);
  });

  it("STOP pauses reminders and asks CS to call; START opts back in; other replies show in the activity", async () => {
    await createDeal();
    const app = await appRow();
    await hook(meta({ messages: [{ from: "918860725996", id: "in1", type: "text", text: { body: "Stop" } }] }));
    let a = await appRow();
    expect(a).toMatchObject({ reminderStatus: "PAUSED", needsCall: true });
    expect((await db.select().from(clients))[0]!.whatsappOptOutAt).not.toBeNull();

    // Even if CS resumes, the reminder job doesn't message an opted-out client.
    await db.update(applications).set({ reminderStatus: "ACTIVE", nextReminderAt: new Date("2026-01-01T06:00:00Z") }).where(eq(applications.id, app.id));
    const sentBefore = (await db.select().from(messageLogs)).length;
    await runReminders(new Date("2026-01-02T06:00:00Z")); // 11:30 IST, outside quiet hours
    expect((await db.select().from(messageLogs)).length).toBe(sentBefore);
    a = await appRow();
    expect(a.reminderStatus).toBe("PAUSED");

    await hook(meta({ messages: [{ from: "918860725996", id: "in2", type: "text", text: { body: "START" } }] }));
    expect((await db.select().from(clients))[0]!.whatsappOptOutAt).toBeNull();
    await hook(meta({ messages: [{ from: "918860725996", id: "in3", type: "text", text: { body: "I paid already" } }] }));
    const reply = await db.select().from(auditLogs).where(eq(auditLogs.action, "whatsapp.reply"));
    expect(reply[0]!.data).toEqual({ text: "I paid already" });
  });

  it("a payload it can't read is kept with a note, and the same delivery twice is processed once", async () => {
    expect((await hook({ something: "else" })).status).toBe(200);
    const [kept] = await db.select().from(webhookEvents).where(eq(webhookEvents.source, "whatsapp"));
    expect(kept!.error).toContain("No delivery report");
    const again = await hook({ something: "else" });
    expect(await again.json()).toMatchObject({ duplicate: true });
  });
});

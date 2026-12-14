import { createHmac } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as webhook } from "@/app/api/webhooks/razorpay/route";
import { applications, auditLogs, messageLogs, paymentRequests, webhookEvents } from "@/db/schema";
import { resetEnvCache } from "@/lib/env";
import { createApplicationRecord } from "@/services/applications";
import {
  confirmPayment,
  ensureActivePayment,
  parsePayToken,
  payUrl,
  reconcileOpenPayments,
  sendBookingRequest,
  verifyReturn,
} from "@/services/payments";
import { freshDb } from "../support/db";

const KEY_SECRET = "test_key_secret_123";
const WEBHOOK_SECRET = "test_webhook_secret_456";

// ---- A fake Razorpay: creates links, reports their status, cancels them --------------------------
type Link = { id: string; reference_id: string; status: string; amount: number; amount_paid: number; currency: string; payments: { payment_id: string; status: string; amount: number }[] };
let links: Map<string, Link>;
let calls: string[];
let seq = 0;

function fakeFetch(url: string | URL, init?: RequestInit): Promise<Response> {
  const u = String(url);
  const method = init?.method ?? "GET";
  calls.push(`${method} ${u}`);
  const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
  if (u === "https://api.razorpay.com/v1/payment_links" && method === "POST") {
    const b = JSON.parse(String(init!.body)) as { reference_id: string; amount: number };
    const id = `plink_${++seq}`;
    links.set(id, { id, reference_id: b.reference_id, status: "created", amount: b.amount, amount_paid: 0, currency: "INR", payments: [] });
    return json({ id, short_url: `https://rzp.io/rzp/${id}` });
  }
  const cancel = /payment_links\/([^/]+)\/cancel$/.exec(u);
  if (cancel) {
    const l = links.get(cancel[1]!);
    if (l && l.status === "created") l.status = "cancelled";
    return json(l ?? {});
  }
  const get = /payment_links\/([^/]+)$/.exec(u);
  if (get && method === "GET") {
    const l = links.get(get[1]!);
    return l ? json(l) : json({ error: { description: "not found" } }, 404);
  }
  return json({}, 200); // anything else (WhatsApp, Zoho) is not configured in tests
}

/** What happens at Razorpay when the client pays a link. */
function payAtRazorpay(linkId: string, paymentId: string, amount?: number) {
  const l = links.get(linkId)!;
  const paid = amount ?? l.amount;
  Object.assign(l, { status: "paid", amount_paid: paid, payments: [{ payment_id: paymentId, status: "captured", amount: paid }] });
  return l;
}

let eventSeq = 0;
async function sendWebhook(event: string, link: Link, opts: { eventId?: string; secret?: string; paymentId?: string } = {}) {
  const body = JSON.stringify({
    event,
    payload: {
      payment_link: { entity: { ...link, payments: undefined } },
      ...(opts.paymentId ? { payment: { entity: { id: opts.paymentId, status: "captured", amount: link.amount_paid } } } : {}),
    },
  });
  const sig = createHmac("sha256", opts.secret ?? WEBHOOK_SECRET).update(body).digest("hex");
  const res = await webhook(
    new Request("http://localhost/api/webhooks/razorpay", {
      method: "POST",
      body,
      headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": opts.eventId ?? `evt_${++eventSeq}`, "content-type": "application/json" },
    }),
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const callbackSig = (linkId: string, ref: string, status: string, paymentId: string) =>
  createHmac("sha256", KEY_SECRET).update(`${linkId}|${ref}|${status}|${paymentId}`).digest("hex");

// ---- Setup -------------------------------------------------------------------------------------
let db: Awaited<ReturnType<typeof freshDb>>;

beforeEach(async () => {
  db = await freshDb();
  links = new Map();
  calls = [];
  process.env.RAZORPAY_KEY_ID = "rzp_test_abc";
  process.env.RAZORPAY_KEY_SECRET = KEY_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
  delete process.env.SMARTPING_AUTH_KEY;
  resetEnvCache();
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
  resetEnvCache();
});

async function bookedApp() {
  const app = await createApplicationRecord(
    {
      clientName: "Rahul Sharma",
      phone: "8860725996",
      email: undefined,
      companyType: "Private Limited",
      state: "Delhi",
      proposedNames: ["Sharma Tech Solutions Private Limited"],
      totalFeeRupees: 15000,
      directorsCount: 1,
      zohoDealId: undefined,
      assignedCsId: undefined,
    },
    { type: "SYSTEM" },
  );
  await sendBookingRequest(app.id);
  const [req] = await db.select().from(paymentRequests).where(eq(paymentRequests.applicationId, app.id));
  return { app, req: req!, link: links.get(req!.razorpayLinkId!)! };
}

const stageOf = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0]!;
const templates = async (id: string) => (await db.select().from(messageLogs).where(eq(messageLogs.applicationId, id))).map((m) => m.template);
const auditCount = async (id: string, action: string) =>
  (await db.select().from(auditLogs).where(and(eq(auditLogs.applicationId, id), eq(auditLogs.action, action)))).length;

// ---- Tests -------------------------------------------------------------------------------------
describe("booking request", () => {
  it("creates a Razorpay link and sends the 4-value WhatsApp with the evergreen /pay/ link", async () => {
    const { app, req } = await bookedApp();
    expect(req.razorpayLinkId).toMatch(/^plink_/);
    expect(req.amount).toBe(200000);
    const [msg] = await db.select().from(messageLogs).where(eq(messageLogs.applicationId, app.id));
    expect(msg!.template).toBe("aarambh_booking_request");
    expect(msg!.params).toEqual(["Rahul Sharma", "Sharma Tech Solutions Private Limited", "₹2,000", payUrl(app.id, "BOOKING")]);
    // Razorpay sends the client back to our public return page
    const create = (vi.mocked(fetch).mock.calls[0]![1]!.body as string);
    expect(JSON.parse(create).callback_url).toBe("http://localhost:3000/pay/return");
  });

  it("pay tokens are signed: a changed character or kind is refused", async () => {
    const { app } = await bookedApp();
    const token = payUrl(app.id, "BOOKING").split("/pay/")[1]!;
    expect(parsePayToken(token)).toEqual({ applicationId: app.id, kind: "BOOKING" });
    expect(parsePayToken(token.replace(/b(?=[0-9a-f]{24}$)/, "a"))).toBeNull(); // BOOKING → ADVANCE
    expect(parsePayToken(token.slice(0, -1) + (token.endsWith("0") ? "1" : "0"))).toBeNull();
    expect(parsePayToken("not-a-token")).toBeNull();
  });
});

describe("Razorpay webhook", () => {
  it("rejects a bad signature without touching anything", async () => {
    const { app, link } = await bookedApp();
    payAtRazorpay(link.id, "pay_1");
    const r = await sendWebhook("payment_link.paid", link, { paymentId: "pay_1", secret: "wrong" });
    expect(r.status).toBe(401);
    expect((await stageOf(app.id)).stage).toBe("BOOKING_PENDING");
    expect(await db.select().from(webhookEvents)).toHaveLength(0);
  });

  it("confirms once: duplicate deliveries and repeat events change nothing", async () => {
    const { app, req, link } = await bookedApp();
    payAtRazorpay(link.id, "pay_1");
    const first = await sendWebhook("payment_link.paid", link, { paymentId: "pay_1", eventId: "evt_A" });
    expect(first).toMatchObject({ status: 200, body: { outcome: "paid" } });

    const app1 = await stageOf(app.id);
    expect(app1.stage).toBe("NAME_PENDING");
    expect(app1.reminderStatus).toBe("STOPPED");
    const [paid] = await db.select().from(paymentRequests).where(eq(paymentRequests.id, req.id));
    expect(paid).toMatchObject({ status: "PAID", method: "RAZORPAY_LINK", razorpayPaymentId: "pay_1" });

    expect((await sendWebhook("payment_link.paid", link, { paymentId: "pay_1", eventId: "evt_A" })).body).toMatchObject({ duplicate: true });
    expect((await sendWebhook("payment_link.paid", link, { paymentId: "pay_1", eventId: "evt_B" })).body).toMatchObject({ outcome: "already_paid" });
    expect((await templates(app.id)).filter((t) => t === "aarambh_booking_receipt")).toHaveLength(1);
  });

  it("does not confirm a lower amount; raises a payment alert for CS", async () => {
    const { app, link } = await bookedApp();
    payAtRazorpay(link.id, "pay_1", 100000);
    const r = await sendWebhook("payment_link.paid", link, { paymentId: "pay_1" });
    expect(r).toMatchObject({ status: 200, body: { outcome: "mismatch" } });
    const a = await stageOf(app.id);
    expect(a.stage).toBe("BOOKING_PENDING");
    expect(a.paymentAlert).toContain("was asked for");
    expect(a.needsCall).toBe(true);
  });

  it("answers 200 for links that aren't ours (another app on the same Razorpay account)", async () => {
    await bookedApp();
    const foreign: Link = { id: "plink_other", reference_id: "x", status: "paid", amount: 50000, amount_paid: 50000, currency: "INR", payments: [] };
    expect(await sendWebhook("payment_link.paid", foreign, { paymentId: "pay_x" })).toMatchObject({ status: 200, body: { outcome: "unmatched" } });
  });

  it("marks expired links; the next tap on the /pay/ link gets a fresh one", async () => {
    const { app, req, link } = await bookedApp();
    link.status = "expired";
    expect((await sendWebhook("payment_link.expired", link)).body).toMatchObject({ outcome: "closed" });
    expect((await db.select().from(paymentRequests).where(eq(paymentRequests.id, req.id)))[0]!.status).toBe("EXPIRED");
    const active = await ensureActivePayment(app.id, "BOOKING");
    expect("request" in active && active.request.id !== req.id && active.request.razorpayLinkId).toBeTruthy();
  });

  it("rolls everything back when confirming fails midway, and the retry completes it", async () => {
    const { app, req, link } = await bookedApp();
    payAtRazorpay(link.id, "pay_1");
    // Simulate a crash during the stage change
    await db.execute(sql`CREATE FUNCTION fail_stage() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated crash'; END $$ LANGUAGE plpgsql`);
    await db.execute(sql`CREATE TRIGGER fail_stage BEFORE UPDATE OF stage ON applications FOR EACH ROW EXECUTE FUNCTION fail_stage()`);
    const failed = await sendWebhook("payment_link.paid", link, { paymentId: "pay_1", eventId: "evt_crash" });
    expect(failed.status).toBe(500); // Razorpay will retry
    expect((await db.select().from(paymentRequests).where(eq(paymentRequests.id, req.id)))[0]!.status).toBe("CREATED"); // not half-done

    await db.execute(sql`DROP TRIGGER fail_stage ON applications`);
    const retried = await sendWebhook("payment_link.paid", link, { paymentId: "pay_1", eventId: "evt_crash" });
    expect(retried.body).toMatchObject({ outcome: "paid" });
    expect((await stageOf(app.id)).stage).toBe("NAME_PENDING");
  });
});

describe("double payments", () => {
  it("a second payment on an old link is flagged for refund once, and the workflow isn't repeated", async () => {
    const { app, req: oldReq, link: oldLink } = await bookedApp();
    // The old link expires in our records; a new one is issued. Assume Razorpay's cancel didn't go through.
    await db.update(paymentRequests).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(paymentRequests.id, oldReq.id));
    const active = await ensureActivePayment(app.id, "BOOKING");
    if (!("request" in active)) throw new Error("expected an open link");
    const newLink = links.get(active.request.razorpayLinkId!)!;
    oldLink.status = "created";

    await sendWebhook("payment_link.paid", payAtRazorpay(newLink.id, "pay_new"), { paymentId: "pay_new" });
    const dup = await sendWebhook("payment_link.paid", payAtRazorpay(oldLink.id, "pay_old"), { paymentId: "pay_old" });
    expect(dup.body).toMatchObject({ outcome: "duplicate" });

    const a = await stageOf(app.id);
    expect(a.stage).toBe("NAME_PENDING");
    expect(a.paymentAlert).toContain("paid twice");
    expect(a.paymentAlert).toContain("pay_old");
    // The same duplicate reported again (another event, the return page, reconciliation): no second alert
    await sendWebhook("payment_link.paid", oldLink, { paymentId: "pay_old" });
    expect(await auditCount(app.id, "payment.duplicate_refund_needed")).toBe(1);
    expect((await templates(app.id)).filter((t) => t === "aarambh_booking_receipt")).toHaveLength(1);
  });

  it("a Razorpay payment after CS recorded a QR payment is flagged too", async () => {
    const { app, link } = await bookedApp();
    await confirmPayment({ applicationId: app.id, kind: "BOOKING", method: "MANUAL", manualReference: "UTR998877", actor: { type: "SYSTEM" } });
    expect(calls).toContain(`POST https://api.razorpay.com/v1/payment_links/${link.id}/cancel`); // the open link is closed
    link.status = "created"; // ...but suppose the client paid before the cancel landed
    const r = await sendWebhook("payment_link.paid", payAtRazorpay(link.id, "pay_late"), { paymentId: "pay_late" });
    expect(r.body).toMatchObject({ outcome: "duplicate" });
    expect((await stageOf(app.id)).paymentAlert).toContain("paid twice");
  });
});

describe("return page and reconciliation (no webhook needed)", () => {
  it("trusts the return URL only with a valid signature, then reads the status from Razorpay", async () => {
    const { app, req, link } = await bookedApp();
    const q = { linkId: link.id, referenceId: req.id, status: "paid", paymentId: "pay_1" };

    // Forged: says paid, wrong signature → nothing happens
    expect(await verifyReturn({ ...q, signature: "f".repeat(64) })).toEqual({ valid: false });
    // Valid signature but Razorpay says the link isn't paid (e.g. UPI still pending) → pending
    const pending = await verifyReturn({ ...q, signature: callbackSig(link.id, req.id, "paid", "pay_1") });
    expect(pending).toMatchObject({ valid: true, outcome: "pending" });
    expect((await stageOf(app.id)).stage).toBe("BOOKING_PENDING");

    payAtRazorpay(link.id, "pay_1");
    const ok = await verifyReturn({ ...q, signature: callbackSig(link.id, req.id, "paid", "pay_1") });
    expect(ok).toMatchObject({ valid: true, outcome: "paid" });
    expect((await stageOf(app.id)).stage).toBe("NAME_PENDING");
  });

  it("the 30-minute check confirms payments whose webhook never arrived", async () => {
    const { app, link } = await bookedApp();
    expect(await reconcileOpenPayments()).toMatchObject({ checked: 1, confirmed: 0 });
    payAtRazorpay(link.id, "pay_1");
    expect(await reconcileOpenPayments()).toMatchObject({ checked: 1, confirmed: 1 });
    expect((await stageOf(app.id)).stage).toBe("NAME_PENDING");
    expect(await reconcileOpenPayments()).toMatchObject({ checked: 0 }); // nothing open any more
  });
});

describe("concurrency", () => {
  it("two requests at once never create two live links", async () => {
    const { app, req } = await bookedApp();
    await db.update(paymentRequests).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(paymentRequests.id, req.id));
    const [a, b] = await Promise.all([ensureActivePayment(app.id, "BOOKING"), ensureActivePayment(app.id, "BOOKING")]);
    const open = await db.select().from(paymentRequests).where(and(eq(paymentRequests.applicationId, app.id), eq(paymentRequests.status, "CREATED")));
    expect(open).toHaveLength(1);
    expect("request" in a && "request" in b && a.request.id === b.request.id).toBe(true);
  });
});

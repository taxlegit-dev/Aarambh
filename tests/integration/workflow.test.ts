import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { applications, clients, staffUsers, documentItems, messageLogs, paymentRequests, persons, uploadInbox } from "@/db/schema";
import { buildChecklist } from "@/domain/checklist";
import { createApplicationRecord } from "@/services/applications";
import { attachUploads, reviewDocument } from "@/services/documents";
import { approveName, markNameApplied, rejectName, submitNewNames } from "@/services/names";
import { confirmPayment, ensureActivePayment, sendBookingRequest } from "@/services/payments";
import { runReminders } from "@/services/reminders";
import { freshDb } from "../support/db";

const STAFF = { type: "STAFF" as const, id: "staff_test" };
const CLIENT = (id: string) => ({ type: "CLIENT" as const, id });

// A weekday at 11:00 IST (05:30 UTC) – outside quiet hours
const at11IST = (daysFromNow: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysFromNow);
  d.setUTCHours(5, 30, 0, 0);
  return d;
};

let db: Awaited<ReturnType<typeof freshDb>>;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(staffUsers).values({ id: STAFF.id, name: "Priya", email: "priya@example.com", passwordHash: "x", role: "CS" });
});

async function newApp(overrides: Partial<Parameters<typeof createApplicationRecord>[0]> = {}) {
  return createApplicationRecord(
    {
      clientName: "Rahul Sharma",
      phone: "9876543210",
      email: "rahul@example.com",
      companyType: "Private Limited",
      state: "Uttar Pradesh",
      proposedNames: ["Sharma Foods Private Limited", "Sharma Agro Private Limited"],
      totalFeeRupees: 15000,
      directorsCount: 2,
      zohoDealId: undefined,
      assignedCsId: undefined,
      ...overrides,
    },
    { type: "SYSTEM" },
  );
}

const messages = async (appId: string) =>
  (await db.select().from(messageLogs).where(eq(messageLogs.applicationId, appId))).map((m) => m.template);

describe("full workflow", () => {
  it("runs deal → booking → name → advance → documents → review → reminders", async () => {
    const app = await newApp();
    expect(app.stage).toBe("BOOKING_PENDING");
    expect(app.docsPending).toBe(11); // 5 per director × 2 + office proof
    expect(await db.select().from(persons).where(eq(persons.applicationId, app.id))).toHaveLength(2);

    // ₹2,000 booking request with a link (dev link because Razorpay isn't configured in tests)
    await sendBookingRequest(app.id);
    const [booking] = await db.select().from(paymentRequests).where(eq(paymentRequests.applicationId, app.id));
    expect(booking!.amount).toBe(200000);
    expect(booking!.shortUrl).toContain("/dev/pay/");
    expect(await messages(app.id)).toContain("aarambh_booking_request");

    // An expired link is replaced. No new message: the evergreen /pay/ link in WhatsApp keeps working.
    await db.update(paymentRequests).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(paymentRequests.id, booking!.id));
    const re = await ensureActivePayment(app.id, "BOOKING");
    expect(re && "request" in re && re.reissued).toBe(true);
    const all = await db.select().from(paymentRequests).where(eq(paymentRequests.applicationId, app.id));
    expect(all.find((p) => p.id === booking!.id)!.status).toBe("EXPIRED");
    expect(await messages(app.id)).not.toContain("aarambh_payment_link");

    // Paid through the Razorpay link → name stage, receipt, follow-ups stop. Second confirm is a no-op.
    const first = await confirmPayment({ applicationId: app.id, kind: "BOOKING", method: "RAZORPAY_LINK", actor: { type: "RAZORPAY" } });
    expect(first.alreadyPaid).toBe(false);
    const again = await confirmPayment({ applicationId: app.id, kind: "BOOKING", method: "MANUAL", actor: STAFF });
    expect(again.alreadyPaid).toBe(true);
    let [row] = await db.select().from(applications).where(eq(applications.id, app.id));
    expect(row!.stage).toBe("NAME_PENDING");
    expect(row!.reminderStatus).toBe("STOPPED");
    expect(await messages(app.id)).toContain("aarambh_booking_receipt");

    // Name rejected → client suggests new names → reapplied → approved
    await markNameApplied(app.id, STAFF);
    await rejectName(app.id, "Too similar to an existing company", STAFF);
    expect(await messages(app.id)).toContain("aarambh_name_rejected");
    await submitNewNames(app.id, ["Sharma Kitchen Foods Private Limited"], CLIENT(app.clientId));
    [row] = await db.select().from(applications).where(eq(applications.id, app.id));
    expect(row!.stage).toBe("NAME_PENDING");
    expect(row!.nameAttempts).toBe(2);
    expect(row!.proposedNames).toEqual(["Sharma Kitchen Foods Private Limited"]);
    await markNameApplied(app.id, STAFF);
    await approveName(app.id, "Sharma Kitchen Foods Private Limited", STAFF);
    [row] = await db.select().from(applications).where(eq(applications.id, app.id));
    expect(row!.stage).toBe("ADVANCE_PENDING");
    expect(row!.approvedName).toBe("SHARMA KITCHEN FOODS PRIVATE LIMITED");
    const [client] = await db.select().from(clients).where(eq(clients.id, app.clientId));
    expect(client!.passwordHash).toBeTruthy();
    const advance = (await db.select().from(paymentRequests).where(eq(paymentRequests.applicationId, app.id))).find((p) => p.kind === "ADVANCE");
    expect(advance!.amount).toBe(750000); // 50% of ₹15,000
    const adv = await db.select().from(messageLogs).where(eq(messageLogs.template, "aarambh_advance_request"));
    expect(adv[0]!.params[5]).toBe("••••••"); // password never logged

    // Portal stays locked until the 50% is confirmed (QR payment → manual)
    await expect(attachUploads(app.id, { files: [{ uploadId: "x", type: "PAN", personIndex: 0 }] }, CLIENT(app.clientId))).rejects.toThrow(/locked/i);
    await confirmPayment({ applicationId: app.id, kind: "ADVANCE", method: "MANUAL", manualReference: "UTR123", actor: STAFF });
    [row] = await db.select().from(applications).where(eq(applications.id, app.id));
    expect(row!.stage).toBe("ONBOARDING");
    expect(row!.reminderStatus).toBe("ACTIVE");
    expect(row!.nextReminderAt).toBeTruthy();
    expect(await messages(app.id)).toContain("aarambh_portal_unlocked");

    // Partial upload: applicant's 5 documents (Aadhaar as two files)
    const inbox = async (name: string) =>
      (
        await db
          .insert(uploadInbox)
          .values({
            applicationId: app.id,
            s3Key: `applications/${app.id}/inbox/${name}-${Math.random()}`,
            originalName: name,
            declaredMime: "image/jpeg",
            mime: "image/jpeg",
            size: 1000,
            analysis: { docType: null, confidence: 0, extracted: {}, issues: [], source: "none" },
          })
          .returning()
      )[0]!.id;
    const mine = [
      { uploadId: await inbox("pan.jpg"), type: "PAN" as const, personIndex: 0 },
      { uploadId: await inbox("aadhaar-front.jpg"), type: "AADHAAR" as const, personIndex: 0 },
      { uploadId: await inbox("aadhaar-back.jpg"), type: "AADHAAR" as const, personIndex: 0 },
      { uploadId: await inbox("photo.jpg"), type: "PHOTO" as const, personIndex: 0 },
      { uploadId: await inbox("sign.jpg"), type: "SIGNATURE" as const, personIndex: 0 },
      { uploadId: await inbox("bank.jpg"), type: "ADDRESS_PROOF" as const, personIndex: 0 },
    ];
    let res = await attachUploads(app.id, { files: mine }, CLIENT(app.clientId));
    expect(res).toEqual({ pending: 6, complete: false });

    // The rest (director 2 + office) → complete, reminders stop
    const rest = [
      ...(["PAN", "AADHAAR", "PHOTO", "SIGNATURE", "ADDRESS_PROOF"] as const).map(async (t) => ({ uploadId: await inbox(`${t}.jpg`), type: t, personIndex: 1 })),
      (async () => ({ uploadId: await inbox("office.jpg"), type: "OFFICE_PROOF" as const, personIndex: null }))(),
    ];
    res = await attachUploads(app.id, { files: await Promise.all(rest) }, CLIENT(app.clientId));
    expect(res).toEqual({ pending: 0, complete: true });
    [row] = await db.select().from(applications).where(eq(applications.id, app.id));
    expect(row!.stage).toBe("DOCS_COMPLETE");
    expect(row!.reminderStatus).toBe("STOPPED");
    expect(await messages(app.id)).toContain("aarambh_docs_complete");

    // CS returns one document → back to ONBOARDING, reminders restart, client told
    const [pan] = await db.select().from(documentItems).where(eq(documentItems.key, "0:PAN"));
    await reviewDocument(pan!.id, { decision: "REJECT", reason: "Photo is blurry, please retake" }, STAFF);
    [row] = await db.select().from(applications).where(eq(applications.id, app.id));
    expect(row!.stage).toBe("ONBOARDING");
    expect(row!.docsPending).toBe(1);
    expect(row!.reminderStatus).toBe("ACTIVE");
    expect(await messages(app.id)).toContain("aarambh_doc_rejected");

    // Reminder job sends exactly one docs reminder listing only what is missing
    const summary = await runReminders(new Date(row!.nextReminderAt!.getTime() + 60_000));
    expect(summary.sent).toBe(1);
    const pending = await db.select().from(messageLogs).where(eq(messageLogs.template, "aarambh_docs_pending"));
    expect(pending.at(-1)!.params[1]).toBe("1");
    expect(pending.at(-1)!.params[2]).toContain("PAN card");

    // Re-upload fixed PAN → complete again; verify all → VERIFIED
    res = await attachUploads(app.id, { files: [{ uploadId: await inbox("pan2.jpg"), type: "PAN", personIndex: 0 }] }, CLIENT(app.clientId));
    expect(res.complete).toBe(true);
    for (const item of await db.select().from(documentItems).where(eq(documentItems.applicationId, app.id))) {
      await reviewDocument(item.id, { decision: "VERIFY" }, STAFF);
    }
    [row] = await db.select().from(applications).where(eq(applications.id, app.id));
    expect(row!.stage).toBe("VERIFIED");
  });

  it("sends 3 daily booking follow-ups, then asks CS/sales to call", async () => {
    const app = await newApp({ phone: "9123456780", directorsCount: 1 });
    const dueAt = async () => (await db.select().from(applications).where(eq(applications.id, app.id)))[0]!.nextReminderAt!;
    for (let i = 0; i < 3; i++) {
      const s = await runReminders(new Date((await dueAt()).getTime() + 60_000));
      expect(s.sent).toBe(1);
    }
    const s = await runReminders(new Date((await dueAt()).getTime() + 60_000));
    expect(s.escalated).toBe(1);
    const [row] = await db.select().from(applications).where(eq(applications.id, app.id));
    expect(row!.needsCall).toBe(true);
    expect(row!.reminderStatus).toBe("ESCALATED");
    expect(row!.paymentFollowups).toBe(3);
  });

  it("holds reminders during quiet hours", async () => {
    const app = await newApp({ phone: "9000000001", directorsCount: 1 });
    const night = at11IST(1);
    night.setUTCHours(17, 0, 0, 0); // 22:30 IST
    const s = await runReminders(night);
    expect(s.deferred).toBe(1);
    const [row] = await db.select().from(applications).where(eq(applications.id, app.id));
    expect(row!.nextReminderAt!.getTime()).toBeGreaterThan(night.getTime());
  });

  it("refuses stage jumps and a fee too small to split", async () => {
    const app = await newApp({ phone: "9000000002" });
    await expect(approveName(app.id, "X Private Limited", STAFF)).rejects.toThrow(/isn't available/);
    await expect(newApp({ phone: "9000000003", totalFeeRupees: 3000 })).rejects.toThrow(/too small/);
    expect(buildChecklist(1)).toHaveLength(6);
  });
});

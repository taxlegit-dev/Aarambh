"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { applications, staffUsers } from "@/db/schema";
import { actionError, type ActionState } from "@/lib/action";
import { createAccessLink, endStaffSession, hashPassword, requireStaffPage, type StaffSession } from "@/lib/auth";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { normalizeIndianMobile } from "@/lib/phone";
import { changeStage, createApplicationRecord, createApplicationSchema, getApplicationWithClient } from "@/services/applications";
import { audit } from "@/services/audit";
import { reviewDocument } from "@/services/documents";
import { approveName, markNameApplied, rejectName } from "@/services/names";
import { clearPaymentAlert, confirmPayment, requestFinalPayment, resendPaymentLink, sendBookingRequest } from "@/services/payments";
import { sendReminderNow, setReminderState } from "@/services/reminders";
import { sendWhatsApp } from "@/services/whatsapp";
import { retryZohoOutbox, testZohoConnection } from "@/services/zoho";

type Fn = (staff: StaffSession, form: FormData) => Promise<string | void>;

/** Runs a CS action with the signed-in staff member and refreshes the application page. */
async function run(form: FormData, fn: Fn, opts: { admin?: boolean } = {}): Promise<ActionState> {
  try {
    const staff = await requireStaffPage(opts.admin ? "ADMIN" : undefined);
    const message = await fn(staff, form);
    const id = form.get("applicationId");
    if (typeof id === "string") revalidatePath(`/cs/applications/${id}`);
    revalidatePath("/cs");
    return { ok: true, message: message || "Done." };
  } catch (e) {
    return actionError(e);
  }
}

const appId = (f: FormData) => z.string().min(1).parse(f.get("applicationId"));
const actor = (s: StaffSession) => ({ type: "STAFF" as const, id: s.staffId });
const kindOf = (f: FormData) => z.enum(["BOOKING", "ADVANCE", "FINAL"]).parse(f.get("kind"));

export async function createApplicationAction(_p: ActionState, form: FormData): Promise<ActionState> {
  let id: string | null = null;
  try {
    const staff = await requireStaffPage();
    const names = String(form.get("proposedNames") ?? "")
      .split(/\n|;/)
      .map((s) => s.trim())
      .filter(Boolean);
    const input = createApplicationSchema.parse({
      clientName: form.get("clientName"),
      phone: form.get("phone"),
      email: form.get("email") ?? "",
      companyType: form.get("companyType"),
      state: form.get("state"),
      proposedNames: names,
      totalFeeRupees: form.get("totalFeeRupees"),
      directorsCount: form.get("directorsCount"),
      zohoDealId: form.get("zohoDealId") ?? "",
      assignedCsId: staff.staffId,
    });
    const app = await createApplicationRecord(input, actor(staff));
    await sendBookingRequest(app.id);
    id = app.id;
  } catch (e) {
    return actionError(e);
  }
  redirect(`/cs/applications/${id}?created=1`);
}

export const nameAppliedAction = async (_p: ActionState, f: FormData) =>
  run(f, async (s) => {
    await markNameApplied(appId(f), actor(s));
    return "Marked as applied with MCA.";
  });

export const approveNameAction = async (_p: ActionState, f: FormData) =>
  run(f, async (s) => {
    const name = z.string().trim().min(3, "Enter the approved name exactly as on the MCA approval").parse(f.get("approvedName"));
    await approveName(appId(f), name, actor(s));
    return "Name approved. Login details and the 50% payment link were sent on WhatsApp.";
  });

export const rejectNameAction = async (_p: ActionState, f: FormData) =>
  run(f, async (s) => {
    const reason = z.string().trim().min(5, "Add the reason so the client can choose better names").parse(f.get("reason"));
    await rejectName(appId(f), reason, actor(s));
    return "Client asked on WhatsApp to suggest new names.";
  });

export const confirmPaymentAction = async (_p: ActionState, f: FormData) =>
  run(f, async (s) => {
    const reference = z.string().trim().min(3, "Enter the UTR / UPI reference").max(100).parse(f.get("reference"));
    const r = await confirmPayment({ applicationId: appId(f), kind: kindOf(f), method: "MANUAL", manualReference: reference, actor: actor(s) });
    return r.alreadyPaid ? "This payment was already recorded." : "Payment recorded. The client has been notified.";
  });

export const clearPaymentAlertAction = async (_p: ActionState, f: FormData) =>
  run(f, async (s) => {
    await clearPaymentAlert(appId(f), actor(s));
    return "Marked as resolved.";
  });

export const resendLinkAction = async (_p: ActionState, f: FormData) =>
  run(f, async (s) => {
    await resendPaymentLink(appId(f), kindOf(f), actor(s));
    return "Payment link sent on WhatsApp.";
  });

export const requestFinalAction = async (_p: ActionState, f: FormData) =>
  run(f, async (s) => {
    await requestFinalPayment(appId(f), actor(s));
    return "Balance payment requested on WhatsApp.";
  });

export const reminderAction = async (_p: ActionState, f: FormData) =>
  run(f, async (s) => {
    const op = z.enum(["PAUSE", "RESUME", "SEND"]).parse(f.get("op"));
    if (op === "SEND") {
      await sendReminderNow(appId(f), s.staffId);
      return "Reminder sent.";
    }
    await setReminderState(appId(f), op, s.staffId);
    return op === "PAUSE" ? "Reminders paused." : "Reminders resumed.";
  });

export const reviewDocAction = async (_p: ActionState, f: FormData) =>
  run(f, async (s) => {
    const itemId = z.string().min(1).parse(f.get("itemId"));
    const decision = z.enum(["VERIFY", "REJECT"]).parse(f.get("decision"));
    if (decision === "VERIFY") await reviewDocument(itemId, { decision }, actor(s));
    else await reviewDocument(itemId, { decision, reason: String(f.get("reason") ?? "") }, actor(s));
    return decision === "VERIFY" ? "Verified." : "Returned to the client with your reason.";
  });

export const completeAction = async (_p: ActionState, f: FormData) =>
  run(f, async (s) => {
    await changeStage(appId(f), "VERIFIED", "COMPLETED", actor(s));
    return "Marked as completed.";
  });

export const cancelAction = async (_p: ActionState, f: FormData) =>
  run(
    f,
    async (s) => {
      const reason = z.string().trim().min(3, "Add a reason").parse(f.get("reason"));
      const { app } = await getApplicationWithClient(appId(f));
      if (app.stage === "CANCELLED" || app.stage === "COMPLETED") throw new AppError("Already closed.", 409, "CLOSED");
      await changeStage(app.id, app.stage, "CANCELLED", actor(s), { reminderStatus: "STOPPED", nextReminderAt: null });
      await audit(app.id, actor(s), "application.cancelled", { reason });
      return "Application cancelled.";
    },
    { admin: true },
  );

export const assignToMeAction = async (_p: ActionState, f: FormData) =>
  run(f, async (s) => {
    await getDb().update(applications).set({ assignedCsId: s.staffId }).where(eq(applications.id, appId(f)));
    await audit(appId(f), actor(s), "application.assigned", { to: s.staffId });
    return "Assigned to you.";
  });

export const callDoneAction = async (_p: ActionState, f: FormData) =>
  run(f, async (s) => {
    const note = z.string().trim().min(3, "Add a short note about the call").max(300).parse(f.get("note"));
    await getDb().update(applications).set({ needsCall: false }).where(eq(applications.id, appId(f)));
    await audit(appId(f), actor(s), "call.logged", { note });
    return "Call logged.";
  });

export const sendLoginLinkAction = async (_p: ActionState, f: FormData) =>
  run(f, async (s) => {
    const { app, client } = await getApplicationWithClient(appId(f));
    const r = await sendWhatsApp({ template: "loginLink", phone: client.phone, userName: client.name, params: [client.name, await createAccessLink(app.id)], applicationId: app.id });
    await audit(app.id, actor(s), "client.login_link_sent", { status: r.status });
    return r.status === "SENT" ? "Login link sent on WhatsApp." : `Message ${r.status.toLowerCase()}: ${r.error ?? ""}`;
  });

// ---------------- Staff (admin only) ----------------

export const addStaffAction = async (_p: ActionState, f: FormData) =>
  run(
    f,
    async (s) => {
      const v = z
        .object({
          name: z.string().trim().min(2, "Enter a name"),
          email: z.string().trim().toLowerCase().email("Enter a valid email"),
          role: z.enum(["CS", "ADMIN"]),
          password: z.string().min(10, "Temporary password: at least 10 characters"),
        })
        .parse(Object.fromEntries(f));
      const [dup] = await getDb().select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.email, v.email));
      if (dup) throw new AppError("Someone with this email already exists.", 409, "DUPLICATE");
      await getDb().insert(staffUsers).values({ name: v.name, email: v.email, role: v.role, passwordHash: await hashPassword(v.password) });
      await audit(null, actor(s), "staff.created", { email: v.email, role: v.role });
      return `${v.name} added. Share the temporary password with them privately.`;
    },
    { admin: true },
  );

export const toggleStaffAction = async (_p: ActionState, f: FormData) =>
  run(
    f,
    async (s) => {
      const id = z.string().min(1).parse(f.get("staffId"));
      if (id === s.staffId) throw new AppError("You can't disable your own account.", 400, "SELF");
      const [u] = await getDb().select().from(staffUsers).where(eq(staffUsers.id, id));
      if (!u) throw new AppError("Not found", 404, "NOT_FOUND");
      await getDb().update(staffUsers).set({ active: !u.active }).where(eq(staffUsers.id, id));
      await audit(null, actor(s), u.active ? "staff.disabled" : "staff.enabled", { email: u.email });
      revalidatePath("/cs/staff");
      return u.active ? "Account disabled." : "Account enabled.";
    },
    { admin: true },
  );

export const resetStaffPasswordAction = async (_p: ActionState, f: FormData) =>
  run(
    f,
    async (s) => {
      const id = z.string().min(1).parse(f.get("staffId"));
      const password = z.string().min(10, "At least 10 characters").parse(f.get("password"));
      await getDb().update(staffUsers).set({ passwordHash: await hashPassword(password), failedLogins: 0, lockedUntil: null }).where(eq(staffUsers.id, id));
      await audit(null, actor(s), "staff.password_reset", { staffId: id });
      return "Password reset. Share it with them privately.";
    },
    { admin: true },
  );

export async function staffLogoutAction() {
  await endStaffSession();
  redirect("/cs/login");
}

// ---------------- Settings (ADMIN) ----------------

export const testZohoAction = async (_p: ActionState, f: FormData) =>
  run(
    f,
    async () => {
      const dealId = String(f.get("dealId") ?? "").trim() || undefined;
      const r = await testZohoConnection(dealId);
      const text = r.lines.map((l) => `${l.ok ? "✓" : "✗"} ${l.text}`).join("\n");
      if (!r.ok) throw new AppError(text, 400, "ZOHO_CHECK_FAILED");
      revalidatePath("/cs/settings");
      return text;
    },
    { admin: true },
  );

export const retryZohoAction = async (_p: ActionState, f: FormData) =>
  run(
    f,
    async () => {
      const r = await retryZohoOutbox();
      revalidatePath("/cs/settings");
      return r.deals ? `Sent to Zoho: ${r.sent} update(s) for ${r.deals} deal(s); failed: ${r.failed}.` : "Nothing waiting for Zoho.";
    },
    { admin: true },
  );

export const testWhatsAppAction = async (_p: ActionState, f: FormData) =>
  run(
    f,
    async (s) => {
      const phone = normalizeIndianMobile(String(f.get("phone") ?? ""));
      if (!phone) throw new AppError("Enter a valid 10-digit Indian mobile number.", 400, "INVALID");
      const r = await sendWhatsApp({ template: "loginLink", phone, userName: s.name, params: [s.name, `${env().APP_URL}/login`] });
      revalidatePath("/cs/settings");
      if (r.status === "FAILED") throw new AppError(`Not sent: ${r.error}`, 502, "WHATSAPP_FAILED");
      if (r.status === "SKIPPED") throw new AppError(`Skipped: ${r.error}`, 400, "WHATSAPP_SKIPPED");
      return `Accepted by SmartPing${r.providerMessageId ? ` (message id ${r.providerMessageId})` : ""}. Check the phone; the delivery report updates the table below.`;
    },
    { admin: true },
  );

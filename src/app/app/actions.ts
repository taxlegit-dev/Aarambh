"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { applications, clients } from "@/db/schema";
import { actionError, type ActionState } from "@/lib/action";
import { checkPassword, endClientSession, hashPassword, requireClientPage } from "@/lib/auth";
import { getApplication } from "@/services/applications";
import { audit } from "@/services/audit";
import { renamePersons } from "@/services/documents";
import { submitNewNames } from "@/services/names";
import { canUpload } from "@/domain/stage";
import { AppError } from "@/lib/errors";

export async function submitNamesAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const s = await requireClientPage();
    const names = ["name1", "name2", "name3"].map((k) => String(form.get(k) ?? "").trim()).filter(Boolean);
    await submitNewNames(s.applicationId, names, { type: "CLIENT", id: s.clientId });
  } catch (e) {
    return actionError(e);
  }
  revalidatePath("/app");
  return { ok: true, message: "Thank you. We'll apply with your new names." };
}

const detailsSchema = z.object({
  activity: z.string().trim().min(10, "Describe the business in a sentence (at least 10 characters)").max(500),
  authorisedCapital: z.coerce.number().int("Enter a whole number").min(1000, "Minimum ₹1,000").max(1_000_000_000),
  officeAddress: z.string().trim().min(15, "Enter the full office address with PIN code").max(500),
  email: z.string().trim().email("Enter a valid email").max(200),
});

export async function saveDetailsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const s = await requireClientPage();
    const app = await getApplication(s.applicationId);
    if (!canUpload(app.stage)) throw new AppError("Details can't be changed at this stage. Contact your advisor.", 409, "WRONG_STAGE");
    const data = detailsSchema.parse({
      activity: form.get("activity"),
      authorisedCapital: form.get("authorisedCapital"),
      officeAddress: form.get("officeAddress"),
      email: form.get("email"),
    });
    const names: { index: number; name: string }[] = [];
    for (const [k, v] of form.entries()) {
      const m = /^person_(\d+)$/.exec(k);
      if (m) names.push({ index: Number(m[1]), name: String(v) });
    }
    if (names.some((n) => n.name.trim().length < 2)) return { error: "Enter every director's full name." };
    await renamePersons(app.id, names, { type: "CLIENT", id: s.clientId });
    await getDb().update(applications).set({ details: data, detailsDoneAt: app.detailsDoneAt ?? new Date() }).where(eq(applications.id, app.id));
    await audit(app.id, { type: "CLIENT", id: s.clientId }, "details.saved");
  } catch (e) {
    return actionError(e);
  }
  redirect("/app/documents");
}

const pwSchema = z
  .object({
    current: z.string().min(1, "Enter your current password"),
    next: z.string().min(8, "Use at least 8 characters").max(100),
    confirm: z.string(),
  })
  .refine((v) => v.next === v.confirm, { message: "The new passwords don't match", path: ["confirm"] });

export async function changePasswordAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const s = await requireClientPage();
    const v = pwSchema.parse(Object.fromEntries(form));
    const [c] = await getDb().select().from(clients).where(eq(clients.id, s.clientId));
    if (!c?.passwordHash || !(await checkPassword(v.current, c.passwordHash))) return { error: "Your current password is wrong." };
    await getDb().update(clients).set({ passwordHash: await hashPassword(v.next) }).where(eq(clients.id, c.id));
    await audit(s.applicationId, { type: "CLIENT", id: s.clientId }, "client.password_changed");
    return { ok: true, message: "Password changed." };
  } catch (e) {
    return actionError(e);
  }
}

export async function logoutAction() {
  await endClientSession();
  redirect("/login");
}

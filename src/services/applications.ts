import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { z } from "zod";
import { getDb, type DbOrTx } from "@/db";
import {
  applications,
  clients,
  documentFiles,
  documentItems,
  paymentRequests,
  persons,
  type Application,
  type Stage,
} from "@/db/schema";
import { buildChecklist, isPendingStatus } from "@/domain/checklist";
import { splitFee } from "@/domain/fees";
import { nextBookingFollowupAt } from "@/domain/reminders";
import { assertTransition, STAGE_LABEL } from "@/domain/stage";
import { env } from "@/lib/env";
import { AppError, conflict, notFound } from "@/lib/errors";
import { createRef } from "@/lib/ids";
import { rupeesToPaise } from "@/lib/money";
import { normalizeIndianMobile } from "@/lib/phone";
import { audit, type Actor } from "./audit";
import { flushZohoOutbox, queueZohoUpdate, zohoFields } from "./zoho";

export const createApplicationSchema = z.object({
  clientName: z.string().trim().min(2, "Enter the client's name").max(120),
  phone: z.string().trim().transform((v, ctx) => {
    const n = normalizeIndianMobile(v);
    if (!n) ctx.addIssue({ code: "custom", message: "Enter a valid 10-digit Indian mobile number" });
    return n ?? "";
  }),
  email: z.string().trim().email("Enter a valid email").max(200).optional().or(z.literal("").transform(() => undefined)),
  companyType: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(80),
  proposedNames: z.array(z.string().trim().min(2).max(150)).min(1, "Add at least one proposed name").max(6),
  totalFeeRupees: z.coerce.number().positive("Enter the total fee").max(10_000_000),
  directorsCount: z.coerce.number().int().min(1).max(15),
  zohoDealId: z.string().trim().max(64).optional().or(z.literal("").transform(() => undefined)),
  assignedCsId: z.string().optional().or(z.literal("").transform(() => undefined)),
});
export type CreateApplicationInput = z.infer<typeof createApplicationSchema>;

/**
 * Creates the client (or reuses them by phone), the application, people, checklist
 * and the booking payment request. The WhatsApp with the ₹2,000 link is sent by the caller
 * through payments.sendBookingRequest so this stays a pure database step.
 */
export async function createApplicationRecord(input: CreateApplicationInput, actor: Actor): Promise<Application> {
  const db = getDb();
  const bookingPaise = rupeesToPaise(env().BOOKING_AMOUNT);
  const totalPaise = rupeesToPaise(input.totalFeeRupees);
  splitFee(totalPaise, bookingPaise); // throws a readable error when the fee is too small

  if (input.zohoDealId) {
    const [dup] = await db.select({ id: applications.id }).from(applications).where(eq(applications.zohoDealId, input.zohoDealId)).limit(1);
    if (dup) throw conflict("An application already exists for this Zoho deal.");
  }

  const app = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(clients).where(eq(clients.phone, input.phone)).limit(1);
    const client =
      existing ??
      (await tx
        .insert(clients)
        .values({ name: input.clientName, phone: input.phone, email: input.email ?? null })
        .returning())[0]!;
    if (existing && (existing.name !== input.clientName || (input.email && existing.email !== input.email))) {
      await tx.update(clients).set({ name: input.clientName, email: input.email ?? existing.email }).where(eq(clients.id, existing.id));
    }

    const checklist = buildChecklist(input.directorsCount);
    const now = new Date();
    const [created] = await tx
      .insert(applications)
      .values({
        ref: createRef(),
        clientId: client.id,
        zohoDealId: input.zohoDealId ?? null,
        companyType: input.companyType,
        state: input.state,
        proposedNames: input.proposedNames,
        totalFee: totalPaise,
        directorsCount: input.directorsCount,
        assignedCsId: input.assignedCsId ?? null,
        stage: "BOOKING_PENDING",
        reminderStatus: "ACTIVE",
        nextReminderAt: nextBookingFollowupAt(0, now),
        docsPending: checklist.length,
      })
      .returning();
    const appRow = created!;

    const people = await tx
      .insert(persons)
      .values(
        Array.from({ length: input.directorsCount }, (_, i) => ({
          applicationId: appRow.id,
          index: i,
          name: i === 0 ? input.clientName : `Director ${i + 1}`,
          role: i === 0 ? "Applicant" : "Director",
        })),
      )
      .returning();
    const personByIndex = new Map(people.map((p) => [p.index, p.id]));

    await tx.insert(documentItems).values(
      checklist.map((c) => ({
        applicationId: appRow.id,
        personId: c.personIndex === null ? null : personByIndex.get(c.personIndex)!,
        key: c.key,
        type: c.type,
      })),
    );
    return appRow;
  });

  await audit(app.id, actor, "application.created", {
    ref: app.ref,
    zohoDealId: app.zohoDealId,
    totalFee: app.totalFee,
    directors: app.directorsCount,
  });
  // Tells the deal that the portal picked it up.
  if (await queueZohoUpdate(app.id, app.zohoDealId, { [zohoFields().stage]: STAGE_LABEL[app.stage] })) await flushZohoOutbox({ applicationId: app.id });
  return app;
}

/** Moves an application to a new stage only if it is still in `from` (safe under concurrent requests). */
export async function changeStage(
  applicationId: string,
  from: Stage,
  to: Stage,
  actor: Actor,
  extra: Omit<PgUpdateSetSource<typeof applications>, "stage"> = {},
  exec: DbOrTx = getDb(),
): Promise<Application> {
  assertTransition(from, to);
  const [row] = await exec
    .update(applications)
    .set({ ...extra, stage: to })
    .where(and(eq(applications.id, applicationId), eq(applications.stage, from)))
    .returning();
  if (!row) {
    const [current] = await exec.select({ stage: applications.stage }).from(applications).where(eq(applications.id, applicationId));
    if (!current) throw notFound("Application not found");
    throw new AppError(
      current.stage === to ? "This step is already done. Please refresh." : `This action isn't available while the application is at "${STAGE_LABEL[current.stage]}".`,
      409,
      "WRONG_STAGE",
    );
  }
  await audit(applicationId, actor, "stage.changed", { from, to }, exec);
  const queued = await queueZohoUpdate(applicationId, row.zohoDealId, { [zohoFields().stage]: STAGE_LABEL[to] }, exec);
  // Inside a transaction the caller sends it after the commit; otherwise send it now.
  if (queued && exec === getDb()) await flushZohoOutbox({ applicationId });
  return row;
}

export async function getApplication(applicationId: string): Promise<Application> {
  const [row] = await getDb().select().from(applications).where(eq(applications.id, applicationId)).limit(1);
  if (!row) throw notFound("Application not found");
  return row;
}

export async function getApplicationWithClient(applicationId: string) {
  const [row] = await getDb()
    .select({ app: applications, client: clients })
    .from(applications)
    .innerJoin(clients, eq(clients.id, applications.clientId))
    .where(eq(applications.id, applicationId))
    .limit(1);
  if (!row) throw notFound("Application not found");
  return row;
}

/** Everything a screen needs about one application. */
export async function loadApplicationBundle(applicationId: string) {
  const db = getDb();
  const { app, client } = await getApplicationWithClient(applicationId);
  const [people, items, payments] = await Promise.all([
    db.select().from(persons).where(eq(persons.applicationId, applicationId)).orderBy(asc(persons.index)),
    db.select().from(documentItems).where(eq(documentItems.applicationId, applicationId)),
    db.select().from(paymentRequests).where(eq(paymentRequests.applicationId, applicationId)).orderBy(desc(paymentRequests.createdAt)),
  ]);
  const itemIds = items.map((i) => i.id);
  const files = itemIds.length
    ? await db
        .select()
        .from(documentFiles)
        .where(and(inArray(documentFiles.itemId, itemIds), eq(documentFiles.active, true)))
        .orderBy(asc(documentFiles.part))
    : [];
  const filesByItem = new Map<string, typeof files>();
  for (const f of files) filesByItem.set(f.itemId, [...(filesByItem.get(f.itemId) ?? []), f]);
  const personIndex = new Map(people.map((p) => [p.id, p.index]));
  const typeOrder = ["PAN", "AADHAAR", "PHOTO", "SIGNATURE", "ADDRESS_PROOF", "OFFICE_PROOF"];
  const sorted = [...items].sort(
    (a, b) =>
      (a.personId ? (personIndex.get(a.personId) ?? 98) : 99) - (b.personId ? (personIndex.get(b.personId) ?? 98) : 99) ||
      typeOrder.indexOf(a.type) - typeOrder.indexOf(b.type),
  );
  return {
    app,
    client,
    persons: people,
    items: sorted.map((i) => ({ ...i, files: filesByItem.get(i.id) ?? [] })),
    payments,
  };
}
export type ApplicationBundle = Awaited<ReturnType<typeof loadApplicationBundle>>;

/** Recounts documents still needed and saves the number on the application. */
export async function recountPending(applicationId: string): Promise<number> {
  const db = getDb();
  const items = await db.select({ status: documentItems.status }).from(documentItems).where(eq(documentItems.applicationId, applicationId));
  const pending = items.filter((i) => isPendingStatus(i.status)).length;
  const [before] = await db.select({ docsPending: applications.docsPending, zohoDealId: applications.zohoDealId }).from(applications).where(eq(applications.id, applicationId));
  await db.update(applications).set({ docsPending: pending }).where(eq(applications.id, applicationId));
  if (before && before.docsPending !== pending && (await queueZohoUpdate(applicationId, before.zohoDealId, { [zohoFields().docsPending]: pending }))) {
    await flushZohoOutbox({ applicationId });
  }
  return pending;
}

export function feeSplitFor(app: Pick<Application, "totalFee">) {
  return splitFee(app.totalFee, rupeesToPaise(env().BOOKING_AMOUNT));
}

export function assertStage(app: Pick<Application, "stage">, allowed: Stage[], message?: string) {
  if (!allowed.includes(app.stage)) throw new AppError(message ?? "This action isn't available at the current stage.", 409, "WRONG_STAGE");
}

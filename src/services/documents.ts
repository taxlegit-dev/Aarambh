import "server-only";
import { and, eq, inArray, isNull, max } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import {
  applications,
  documentFiles,
  documentItems,
  docType as docTypeEnum,
  persons,
  uploadInbox,
  type DocType,
  type InboxAnalysis,
} from "@/db/schema";
import { COMPANY_KEY, DOC_INFO, personKey } from "@/domain/checklist";
import { ALLOWED_UPLOAD_TYPES, extensionFor, guessTypeFromName, MAX_UPLOAD_BYTES, sniffMime } from "@/domain/documents";
import { afterRejectReminderAt } from "@/domain/reminders";
import { canUpload } from "@/domain/stage";
import { createAccessLink } from "@/lib/auth";
import { AppError, notFound, portalLocked } from "@/lib/errors";
import { createId } from "@/lib/ids";
import { audit, type Actor } from "./audit";
import { changeStage, getApplication, getApplicationWithClient, recountPending } from "./applications";
import { readDocument } from "./document-reader";
import { getObject, presignUpload } from "./s3";
import { sendWhatsApp } from "./whatsapp";

export const uploadRequestSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  mime: z.enum(ALLOWED_UPLOAD_TYPES, { error: "Choose a JPG, PNG, WebP or PDF file." }),
  size: z.number().int().positive().max(MAX_UPLOAD_BYTES, "Files must be 10 MB or smaller"),
});

async function assertCanUpload(applicationId: string) {
  const app = await getApplication(applicationId);
  if (!canUpload(app.stage)) {
    if (app.stage === "VERIFIED" || app.stage === "COMPLETED") {
      throw new AppError("Your documents are already verified. Contact your advisor to change one.", 409, "REVIEW_DONE");
    }
    throw portalLocked();
  }
  return app;
}

/** Step 1: a presigned S3 form so the phone uploads directly to private storage. */
export async function requestUpload(applicationId: string, input: z.infer<typeof uploadRequestSchema>) {
  await assertCanUpload(applicationId);
  const key = `applications/${applicationId}/inbox/${createId()}.${extensionFor(input.mime)}`;
  const post = await presignUpload(key, input.mime, MAX_UPLOAD_BYTES);
  const [row] = await getDb()
    .insert(uploadInbox)
    .values({ applicationId, s3Key: key, originalName: input.fileName, declaredMime: input.mime })
    .returning();
  return { uploadId: row!.id, url: post.url, fields: post.fields };
}

/** Step 2: checks the stored file is what it claims to be, then reads it with AI. */
export async function analyzeUpload(applicationId: string, uploadId: string): Promise<InboxAnalysis & { uploadId: string }> {
  await assertCanUpload(applicationId);
  const db = getDb();
  const [row] = await db
    .select()
    .from(uploadInbox)
    .where(and(eq(uploadInbox.id, uploadId), eq(uploadInbox.applicationId, applicationId), isNull(uploadInbox.attachedAt)))
    .limit(1);
  if (!row) throw notFound("Upload not found. Please choose the file again.");
  if (row.analysis) return { ...row.analysis, uploadId };

  const obj = await getObject(row.s3Key);
  if (obj.size > MAX_UPLOAD_BYTES) throw new AppError("File is larger than 10 MB.", 413, "TOO_LARGE");
  const mime = sniffMime(obj.bytes.subarray(0, 16));
  if (!mime || mime !== row.declaredMime) {
    throw new AppError("This file isn't a real JPG, PNG, WebP or PDF. Please choose another.", 415, "BAD_FILE");
  }

  const reading = await readDocument(obj.bytes, mime, row.originalName);
  const fromName = guessTypeFromName(row.originalName);
  const analysis: InboxAnalysis = reading
    ? { docType: reading.docType ?? fromName, confidence: reading.confidence, extracted: reading.extracted, issues: reading.issues, source: "ai" }
    : { docType: fromName, confidence: fromName ? 0.4 : 0, extracted: {}, issues: [], source: fromName ? "filename" : "none" };

  await db.update(uploadInbox).set({ mime, size: obj.size, analysis }).where(eq(uploadInbox.id, row.id));
  return { ...analysis, uploadId };
}

export const attachSchema = z.object({
  files: z
    .array(
      z.object({
        uploadId: z.string().min(1),
        type: z.enum(docTypeEnum.enumValues),
        personIndex: z.number().int().min(0).max(14).nullable(),
      }),
    )
    .min(1)
    .max(20),
});

export type AttachResult = { pending: number; complete: boolean };

/**
 * Step 3: the client confirmed which document each file is. Files for the same document in one
 * batch (Aadhaar front + back) are kept together; a new batch replaces the previous one.
 */
export async function attachUploads(applicationId: string, input: z.infer<typeof attachSchema>, actor: Actor): Promise<AttachResult> {
  const app = await assertCanUpload(applicationId);
  const db = getDb();
  const ids = input.files.map((f) => f.uploadId);
  const inbox = await db
    .select()
    .from(uploadInbox)
    .where(and(eq(uploadInbox.applicationId, applicationId), inArray(uploadInbox.id, ids), isNull(uploadInbox.attachedAt)));
  const inboxById = new Map(inbox.map((r) => [r.id, r]));

  const people = await db.select().from(persons).where(eq(persons.applicationId, applicationId));
  const items = await db.select().from(documentItems).where(eq(documentItems.applicationId, applicationId));
  const itemByKey = new Map(items.map((i) => [i.key, i]));

  // Group files by checklist item
  const groups = new Map<string, { itemId: string; type: DocType; rows: typeof inbox }>();
  for (const f of input.files) {
    const row = inboxById.get(f.uploadId);
    if (!row || !row.mime) throw new AppError("A file wasn't checked yet. Please try again.", 409, "NOT_ANALYZED");
    let key: string;
    if (f.type === "OFFICE_PROOF") key = COMPANY_KEY;
    else {
      if (f.personIndex === null || !people.some((p) => p.index === f.personIndex)) throw new AppError("Choose whose document this is.", 400, "BAD_PERSON");
      key = personKey(f.personIndex, f.type);
    }
    const item = itemByKey.get(key);
    if (!item) throw new AppError("That document isn't on your checklist.", 400, "BAD_ITEM");
    if (item.status === "VERIFIED") throw new AppError(`${DOC_INFO[f.type].label} is already verified.`, 409, "ALREADY_VERIFIED");
    const g = groups.get(key) ?? { itemId: item.id, type: f.type, rows: [] };
    g.rows.push(row);
    groups.set(key, g);
  }

  await db.transaction(async (tx) => {
    for (const g of groups.values()) {
      const [{ v } = { v: 0 }] = await tx.select({ v: max(documentFiles.version) }).from(documentFiles).where(eq(documentFiles.itemId, g.itemId));
      const version = (v ?? 0) + 1;
      await tx.update(documentFiles).set({ active: false }).where(eq(documentFiles.itemId, g.itemId));
      await tx.insert(documentFiles).values(
        g.rows.map((r, i) => ({
          itemId: g.itemId,
          s3Key: r.s3Key,
          originalName: r.originalName,
          mime: r.mime!,
          size: r.size ?? 0,
          version,
          part: i + 1,
        })),
      );
      // Keep the AI reading only when it agrees with the type the client chose.
      const readings = g.rows.map((r) => r.analysis).filter((a): a is InboxAnalysis => Boolean(a && a.source === "ai" && a.docType === g.type));
      const best = readings.sort((a, b) => b.confidence - a.confidence)[0];
      await tx
        .update(documentItems)
        .set({
          status: "UPLOADED",
          extracted: best?.extracted ?? null,
          aiIssues: [...new Set(g.rows.flatMap((r) => r.analysis?.issues ?? []))],
          rejectReason: null,
          reviewedById: null,
          reviewedAt: null,
        })
        .where(eq(documentItems.id, g.itemId));
      await tx.update(uploadInbox).set({ attachedAt: new Date() }).where(inArray(uploadInbox.id, g.rows.map((r) => r.id)));
    }
  });

  await audit(applicationId, actor, "documents.uploaded", {
    items: [...groups.values()].map((g) => ({ type: g.type, files: g.rows.length })),
  });
  return afterDocumentChange(app.id);
}

/** Recounts and, when nothing is pending, moves to DOCS_COMPLETE and stops reminders. */
async function afterDocumentChange(applicationId: string): Promise<AttachResult> {
  const pending = await recountPending(applicationId);
  const { app, client } = await getApplicationWithClient(applicationId);
  if (pending === 0 && app.stage === "ONBOARDING") {
    await changeStage(applicationId, "ONBOARDING", "DOCS_COMPLETE", { type: "SYSTEM" }, {
      reminderStatus: "STOPPED",
      nextReminderAt: null,
      needsCall: false,
      docsCompletedAt: new Date(),
    });
    await sendWhatsApp({
      template: "docsComplete",
      phone: client.phone,
      userName: client.name,
      params: [client.name, app.approvedName ?? app.proposedNames[0] ?? "your company"],
      applicationId,
    });
    return { pending, complete: true };
  }
  return { pending, complete: pending === 0 };
}

export const reviewSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("VERIFY") }),
  z.object({ decision: z.literal("REJECT"), reason: z.string().trim().min(5, "Tell the client what to fix").max(300) }),
]);

/** CS verifies or returns one document. A return reopens uploads and restarts reminders. */
export async function reviewDocument(itemId: string, input: z.infer<typeof reviewSchema>, actor: Actor & { type: "STAFF" }) {
  const db = getDb();
  const [item] = await db.select().from(documentItems).where(eq(documentItems.id, itemId)).limit(1);
  if (!item) throw notFound("Document not found");
  if (item.status === "PENDING") throw new AppError("Nothing has been uploaded for this document yet.", 409, "NOTHING_TO_REVIEW");
  const { app, client } = await getApplicationWithClient(item.applicationId);
  if (!["ONBOARDING", "DOCS_COMPLETE", "VERIFIED"].includes(app.stage)) throw new AppError("Documents can't be reviewed at this stage.", 409, "WRONG_STAGE");
  const now = new Date();

  if (input.decision === "VERIFY") {
    await db.update(documentItems).set({ status: "VERIFIED", rejectReason: null, reviewedById: actor.id, reviewedAt: now }).where(eq(documentItems.id, itemId));
    await audit(app.id, actor, "document.verified", { type: item.type, key: item.key });
    const all = await db.select({ status: documentItems.status }).from(documentItems).where(eq(documentItems.applicationId, app.id));
    if (app.stage === "DOCS_COMPLETE" && all.every((i) => i.status === "VERIFIED")) {
      await changeStage(app.id, "DOCS_COMPLETE", "VERIFIED", actor);
    }
    return;
  }

  await db
    .update(documentItems)
    .set({ status: "REJECTED", rejectReason: input.reason, reviewedById: actor.id, reviewedAt: now })
    .where(eq(documentItems.id, itemId));
  await audit(app.id, actor, "document.rejected", { type: item.type, key: item.key, reason: input.reason });
  await recountPending(app.id);
  const restart = { reminderStatus: "ACTIVE" as const, reminderCount: 0, reminderAnchorAt: now, nextReminderAt: afterRejectReminderAt(now), needsCall: false };
  if (app.stage === "DOCS_COMPLETE" || app.stage === "VERIFIED") {
    await changeStage(app.id, app.stage, "ONBOARDING", actor, { ...restart, docsCompletedAt: null });
  } else {
    await db.update(applications).set(restart).where(eq(applications.id, app.id));
  }

  const [person] = item.personId ? await db.select().from(persons).where(eq(persons.id, item.personId)) : [];
  const label = DOC_INFO[item.type].label + (person && app.directorsCount > 1 ? ` (${person.name})` : "");
  await sendWhatsApp({
    template: "docRejected",
    phone: client.phone,
    userName: client.name,
    params: [client.name, label, input.reason, await createAccessLink(app.id)],
    applicationId: app.id,
  });
}

/** Lets the client name each director (names start as "Director 2" etc.). */
export async function renamePersons(applicationId: string, names: { index: number; name: string }[], actor: Actor) {
  const db = getDb();
  for (const n of names) {
    const clean = n.name.trim().slice(0, 120);
    if (clean.length < 2) continue;
    await db.update(persons).set({ name: clean }).where(and(eq(persons.applicationId, applicationId), eq(persons.index, n.index)));
  }
  await audit(applicationId, actor, "persons.renamed", { count: names.length });
}

export async function getFileForViewer(fileId: string) {
  const [row] = await getDb()
    .select({ file: documentFiles, applicationId: documentItems.applicationId })
    .from(documentFiles)
    .innerJoin(documentItems, eq(documentItems.id, documentFiles.itemId))
    .where(eq(documentFiles.id, fileId))
    .limit(1);
  if (!row) throw notFound("File not found");
  return row;
}

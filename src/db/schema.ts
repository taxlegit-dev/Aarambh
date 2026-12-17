// Aarambh Revamp — data model (Drizzle ORM, PostgreSQL / Supabase)
// Money is stored in paise (integer). Timestamps are UTC.
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createId } from "../lib/ids";

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => createId());
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const ts = (name: string) => timestamp(name, { withTimezone: true });

export const staffRole = pgEnum("staff_role", ["CS", "ADMIN"]);
export const stage = pgEnum("stage", [
  "BOOKING_PENDING", // waiting for the ₹2,000 booking payment
  "NAME_PENDING", // booking paid; CS to file the name application
  "NAME_APPLIED", // filed with MCA
  "NAME_REJECTED", // waiting for the client to suggest new names
  "ADVANCE_PENDING", // name approved; portal locked until 50% is paid
  "ONBOARDING", // portal unlocked; details and documents in progress
  "DOCS_COMPLETE", // all documents uploaded; waiting for CS review
  "VERIFIED", // CS verified every document
  "COMPLETED", // incorporation done
  "CANCELLED",
]);
export const reminderStatus = pgEnum("reminder_status", ["ACTIVE", "PAUSED", "STOPPED", "ESCALATED"]);
export const paymentKind = pgEnum("payment_kind", ["BOOKING", "ADVANCE", "FINAL"]);
export const paymentStatus = pgEnum("payment_status", ["CREATED", "PAID", "EXPIRED", "CANCELLED"]);
export const paymentMethod = pgEnum("payment_method", ["RAZORPAY_LINK", "MANUAL"]);
export const docType = pgEnum("doc_type", [
  "PAN",
  "AADHAAR",
  "PHOTO",
  "SIGNATURE",
  "ADDRESS_PROOF",
  "OFFICE_PROOF",
]);
export const docStatus = pgEnum("doc_status", ["PENDING", "UPLOADED", "VERIFIED", "REJECTED"]);
export const actorType = pgEnum("actor_type", ["SYSTEM", "CLIENT", "STAFF", "ZOHO", "RAZORPAY"]);

export const staffUsers = pgTable("staff_users", {
  id: id(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: staffRole("role").notNull().default("CS"),
  active: boolean("active").notNull().default(true),
  failedLogins: integer("failed_logins").notNull().default(0),
  lockedUntil: ts("locked_until"),
  lastLoginAt: ts("last_login_at"),
  createdAt: createdAt(),
});

export const clients = pgTable("clients", {
  id: id(),
  name: text("name").notNull(),
  phone: text("phone").notNull().unique(), // 10-digit Indian mobile, digits only
  email: text("email"),
  passwordHash: text("password_hash"),
  failedLogins: integer("failed_logins").notNull().default(0),
  lockedUntil: ts("locked_until"),
  // Set when the client replied STOP on WhatsApp: automatic reminders stop and CS is asked to call.
  whatsappOptOutAt: ts("whatsapp_opt_out_at"),
  createdAt: createdAt(),
});

export type ApplicationDetails = {
  activity?: string;
  authorisedCapital?: number; // rupees
  officeAddress?: string;
  email?: string;
};

export const applications = pgTable(
  "applications",
  {
    id: id(),
    ref: text("ref").notNull().unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => clients.id),
    zohoDealId: text("zoho_deal_id").unique(),
    companyType: text("company_type").notNull(),
    state: text("state").notNull(),
    proposedNames: text("proposed_names").array().notNull().default(sql`'{}'::text[]`),
    approvedName: text("approved_name"),
    nameAttempts: integer("name_attempts").notNull().default(1),
    nameNote: text("name_note"),
    stage: stage("stage").notNull().default("BOOKING_PENDING"),
    totalFee: integer("total_fee").notNull(), // paise
    directorsCount: integer("directors_count").notNull().default(1),
    details: jsonb("details").$type<ApplicationDetails>(),
    detailsDoneAt: ts("details_done_at"),
    assignedCsId: text("assigned_cs_id").references(() => staffUsers.id),
    reminderStatus: reminderStatus("reminder_status").notNull().default("ACTIVE"),
    nextReminderAt: ts("next_reminder_at"),
    reminderAnchorAt: ts("reminder_anchor_at"), // when the current document-reminder cycle started
    reminderCount: integer("reminder_count").notNull().default(0),
    paymentFollowups: integer("payment_followups").notNull().default(0),
    needsCall: boolean("needs_call").notNull().default(false),
    // Set when a payment needs a person to look at it (paid twice, wrong amount). Cleared by CS.
    paymentAlert: text("payment_alert"),
    docsPending: integer("docs_pending").notNull().default(0),
    docsCompletedAt: ts("docs_completed_at"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index("applications_stage_idx").on(t.stage), index("applications_next_reminder_idx").on(t.nextReminderAt)],
);

export const persons = pgTable(
  "persons",
  {
    id: id(),
    applicationId: text("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    index: integer("index").notNull(), // 0 = applicant
    name: text("name").notNull(),
    role: text("role").notNull().default("Director"),
  },
  (t) => [uniqueIndex("persons_app_index_uq").on(t.applicationId, t.index)],
);

export type Extracted = {
  name?: string | null;
  number?: string | null; // PAN in full; Aadhaar masked to last 4
  dob?: string | null;
  address?: string | null;
  documentDate?: string | null;
  confidence?: number;
};

export const documentItems = pgTable(
  "document_items",
  {
    id: id(),
    applicationId: text("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    personId: text("person_id").references(() => persons.id, { onDelete: "cascade" }),
    key: text("key").notNull(), // "<personIndex>:<TYPE>" or "company:OFFICE_PROOF"
    type: docType("type").notNull(),
    status: docStatus("status").notNull().default("PENDING"),
    extracted: jsonb("extracted").$type<Extracted>(),
    aiIssues: text("ai_issues").array().notNull().default(sql`'{}'::text[]`),
    rejectReason: text("reject_reason"),
    reviewedById: text("reviewed_by_id").references(() => staffUsers.id),
    reviewedAt: ts("reviewed_at"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex("document_items_app_key_uq").on(t.applicationId, t.key)],
);

export const documentFiles = pgTable("document_files", {
  id: id(),
  itemId: text("item_id")
    .notNull()
    .references(() => documentItems.id, { onDelete: "cascade" }),
  s3Key: text("s3_key").notNull().unique(),
  originalName: text("original_name").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  version: integer("version").notNull(), // upload batch for this item: 1, 2, 3…
  part: integer("part").notNull().default(1), // e.g. Aadhaar front = 1, back = 2
  active: boolean("active").notNull().default(true), // false once replaced by a newer batch
  uploadedAt: createdAt(),
});

export type InboxAnalysis = {
  docType: DocType | null;
  confidence: number;
  extracted: Extracted;
  issues: string[];
  source: "ai" | "filename" | "none";
};

// Files uploaded to S3 but not yet attached to a checklist item. The server keeps the
// AI reading here so it never has to trust values sent back by the browser.
export const uploadInbox = pgTable("upload_inbox", {
  id: id(),
  applicationId: text("application_id")
    .notNull()
    .references(() => applications.id, { onDelete: "cascade" }),
  s3Key: text("s3_key").notNull().unique(),
  originalName: text("original_name").notNull(),
  declaredMime: text("declared_mime").notNull(),
  mime: text("mime"), // confirmed from the file's first bytes
  size: integer("size"),
  analysis: jsonb("analysis").$type<InboxAnalysis>(),
  attachedAt: ts("attached_at"),
  createdAt: createdAt(),
});

export const paymentRequests = pgTable(
  "payment_requests",
  {
    id: id(),
    applicationId: text("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    kind: paymentKind("kind").notNull(),
    amount: integer("amount").notNull(), // paise
    status: paymentStatus("status").notNull().default("CREATED"),
    method: paymentMethod("method"),
    razorpayLinkId: text("razorpay_link_id").unique(),
    shortUrl: text("short_url"),
    expiresAt: ts("expires_at"),
    razorpayPaymentId: text("razorpay_payment_id"),
    manualReference: text("manual_reference"),
    paidAt: ts("paid_at"),
    confirmedById: text("confirmed_by_id"),
    checkedAt: ts("checked_at"), // last time the link's status was fetched from Razorpay
    createdAt: createdAt(),
  },
  (t) => [
    index("payment_requests_app_kind_idx").on(t.applicationId, t.kind, t.status),
    // At most one open link per payment, so two requests at once can't create two live links.
    uniqueIndex("payment_requests_one_open_uq").on(t.applicationId, t.kind).where(sql`status = 'CREATED'`),
    // A Razorpay payment is recorded against one request only.
    uniqueIndex("payment_requests_rzp_payment_uq").on(t.razorpayPaymentId),
  ],
);

export const accessLinks = pgTable("access_links", {
  id: id(),
  applicationId: text("application_id")
    .notNull()
    .references(() => applications.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: ts("expires_at").notNull(),
  lastUsedAt: ts("last_used_at"),
  createdAt: createdAt(),
});

export const messageLogs = pgTable(
  "message_logs",
  {
    id: id(),
    applicationId: text("application_id").references(() => applications.id, { onDelete: "cascade" }),
    template: text("template").notNull(),
    phone: text("phone").notNull(),
    params: text("params").array().notNull().default(sql`'{}'::text[]`),
    status: text("status").notNull(), // SENT | SKIPPED | FAILED
    error: text("error"),
    providerMessageId: text("provider_message_id"), // id returned by SmartPing, matched by delivery reports
    deliveryStatus: text("delivery_status"), // sent | delivered | read | failed (from delivery reports)
    deliveryUpdatedAt: ts("delivery_updated_at"),
    createdAt: createdAt(),
  },
  (t) => [index("message_logs_app_idx").on(t.applicationId, t.createdAt), index("message_logs_provider_idx").on(t.providerMessageId)],
);

// Updates waiting to be written to the Zoho deal. Written in the same transaction as the change
// they describe, sent straight after, and retried by the cron job until Zoho accepts them.
export const crmOutbox = pgTable(
  "crm_outbox",
  {
    id: id(),
    applicationId: text("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    dealId: text("deal_id").notNull(),
    fields: jsonb("fields").$type<Record<string, string | number>>().notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
    lastError: text("last_error"),
    doneAt: ts("done_at"),
    createdAt: createdAt(),
  },
  (t) => [index("crm_outbox_due_idx").on(t.doneAt, t.nextAttemptAt)],
);

export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: id(),
    source: text("source").notNull(),
    externalId: text("external_id").notNull(),
    payload: jsonb("payload").notNull(),
    processedAt: ts("processed_at"),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("webhook_events_source_ext_uq").on(t.source, t.externalId)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: id(),
    applicationId: text("application_id").references(() => applications.id, { onDelete: "cascade" }),
    actorType: actorType("actor_type").notNull(),
    actorId: text("actor_id"),
    action: text("action").notNull(),
    data: jsonb("data"),
    createdAt: createdAt(),
  },
  (t) => [index("audit_logs_app_idx").on(t.applicationId, t.createdAt)],
);

export type Application = typeof applications.$inferSelect;
export type Client = typeof clients.$inferSelect;
export type Person = typeof persons.$inferSelect;
export type DocumentItem = typeof documentItems.$inferSelect;
export type DocumentFile = typeof documentFiles.$inferSelect;
export type PaymentRequest = typeof paymentRequests.$inferSelect;
export type UploadInbox = typeof uploadInbox.$inferSelect;
export type CrmOutbox = typeof crmOutbox.$inferSelect;
export type MessageLog = typeof messageLogs.$inferSelect;
export type StaffUser = typeof staffUsers.$inferSelect;
export type Stage = (typeof stage.enumValues)[number];
export type DocType = (typeof docType.enumValues)[number];
export type PaymentKind = (typeof paymentKind.enumValues)[number];

CREATE TYPE "public"."actor_type" AS ENUM('SYSTEM', 'CLIENT', 'STAFF', 'ZOHO', 'RAZORPAY');--> statement-breakpoint
CREATE TYPE "public"."doc_status" AS ENUM('PENDING', 'UPLOADED', 'VERIFIED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."doc_type" AS ENUM('PAN', 'AADHAAR', 'PHOTO', 'SIGNATURE', 'ADDRESS_PROOF', 'OFFICE_PROOF');--> statement-breakpoint
CREATE TYPE "public"."payment_kind" AS ENUM('BOOKING', 'ADVANCE', 'FINAL');--> statement-breakpoint
CREATE TYPE "public"."payment_method" AS ENUM('RAZORPAY_LINK', 'MANUAL');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('CREATED', 'PAID', 'EXPIRED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."reminder_status" AS ENUM('ACTIVE', 'PAUSED', 'STOPPED', 'ESCALATED');--> statement-breakpoint
CREATE TYPE "public"."staff_role" AS ENUM('CS', 'ADMIN');--> statement-breakpoint
CREATE TYPE "public"."stage" AS ENUM('BOOKING_PENDING', 'NAME_PENDING', 'NAME_APPLIED', 'NAME_REJECTED', 'ADVANCE_PENDING', 'ONBOARDING', 'DOCS_COMPLETE', 'VERIFIED', 'COMPLETED', 'CANCELLED');--> statement-breakpoint
CREATE TABLE "access_links" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_links_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "applications" (
	"id" text PRIMARY KEY NOT NULL,
	"ref" text NOT NULL,
	"client_id" text NOT NULL,
	"zoho_deal_id" text,
	"company_type" text NOT NULL,
	"state" text NOT NULL,
	"proposed_names" text[] DEFAULT '{}'::text[] NOT NULL,
	"approved_name" text,
	"name_attempts" integer DEFAULT 1 NOT NULL,
	"name_note" text,
	"stage" "stage" DEFAULT 'BOOKING_PENDING' NOT NULL,
	"total_fee" integer NOT NULL,
	"directors_count" integer DEFAULT 1 NOT NULL,
	"details" jsonb,
	"details_done_at" timestamp with time zone,
	"assigned_cs_id" text,
	"reminder_status" "reminder_status" DEFAULT 'ACTIVE' NOT NULL,
	"next_reminder_at" timestamp with time zone,
	"reminder_anchor_at" timestamp with time zone,
	"reminder_count" integer DEFAULT 0 NOT NULL,
	"payment_followups" integer DEFAULT 0 NOT NULL,
	"needs_call" boolean DEFAULT false NOT NULL,
	"docs_pending" integer DEFAULT 0 NOT NULL,
	"docs_completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "applications_ref_unique" UNIQUE("ref"),
	CONSTRAINT "applications_zoho_deal_id_unique" UNIQUE("zoho_deal_id")
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text,
	"actor_type" "actor_type" NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clients" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"email" text,
	"password_hash" text,
	"failed_logins" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clients_phone_unique" UNIQUE("phone")
);
--> statement-breakpoint
CREATE TABLE "document_files" (
	"id" text PRIMARY KEY NOT NULL,
	"item_id" text NOT NULL,
	"s3_key" text NOT NULL,
	"original_name" text NOT NULL,
	"mime" text NOT NULL,
	"size" integer NOT NULL,
	"version" integer NOT NULL,
	"part" integer DEFAULT 1 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_files_s3_key_unique" UNIQUE("s3_key")
);
--> statement-breakpoint
CREATE TABLE "document_items" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"person_id" text,
	"key" text NOT NULL,
	"type" "doc_type" NOT NULL,
	"status" "doc_status" DEFAULT 'PENDING' NOT NULL,
	"extracted" jsonb,
	"ai_issues" text[] DEFAULT '{}'::text[] NOT NULL,
	"reject_reason" text,
	"reviewed_by_id" text,
	"reviewed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "message_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text,
	"template" text NOT NULL,
	"phone" text NOT NULL,
	"params" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"kind" "payment_kind" NOT NULL,
	"amount" integer NOT NULL,
	"status" "payment_status" DEFAULT 'CREATED' NOT NULL,
	"method" "payment_method",
	"razorpay_link_id" text,
	"short_url" text,
	"expires_at" timestamp with time zone,
	"razorpay_payment_id" text,
	"manual_reference" text,
	"paid_at" timestamp with time zone,
	"confirmed_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_requests_razorpay_link_id_unique" UNIQUE("razorpay_link_id")
);
--> statement-breakpoint
CREATE TABLE "persons" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"index" integer NOT NULL,
	"name" text NOT NULL,
	"role" text DEFAULT 'Director' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "staff_users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" "staff_role" DEFAULT 'CS' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"failed_logins" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "upload_inbox" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"s3_key" text NOT NULL,
	"original_name" text NOT NULL,
	"declared_mime" text NOT NULL,
	"mime" text,
	"size" integer,
	"analysis" jsonb,
	"attached_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "upload_inbox_s3_key_unique" UNIQUE("s3_key")
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"id" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"external_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"processed_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "access_links" ADD CONSTRAINT "access_links_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_assigned_cs_id_staff_users_id_fk" FOREIGN KEY ("assigned_cs_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_files" ADD CONSTRAINT "document_files_item_id_document_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."document_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_items" ADD CONSTRAINT "document_items_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_items" ADD CONSTRAINT "document_items_person_id_persons_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."persons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_items" ADD CONSTRAINT "document_items_reviewed_by_id_staff_users_id_fk" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_logs" ADD CONSTRAINT "message_logs_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "persons" ADD CONSTRAINT "persons_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_inbox" ADD CONSTRAINT "upload_inbox_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "applications_stage_idx" ON "applications" USING btree ("stage");--> statement-breakpoint
CREATE INDEX "applications_next_reminder_idx" ON "applications" USING btree ("next_reminder_at");--> statement-breakpoint
CREATE INDEX "audit_logs_app_idx" ON "audit_logs" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "document_items_app_key_uq" ON "document_items" USING btree ("application_id","key");--> statement-breakpoint
CREATE INDEX "message_logs_app_idx" ON "message_logs" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE INDEX "payment_requests_app_kind_idx" ON "payment_requests" USING btree ("application_id","kind","status");--> statement-breakpoint
CREATE UNIQUE INDEX "persons_app_index_uq" ON "persons" USING btree ("application_id","index");--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_events_source_ext_uq" ON "webhook_events" USING btree ("source","external_id");
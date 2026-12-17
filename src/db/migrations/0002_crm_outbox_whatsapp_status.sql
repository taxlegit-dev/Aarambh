CREATE TABLE "crm_outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"deal_id" text NOT NULL,
	"fields" jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "whatsapp_opt_out_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message_logs" ADD COLUMN "provider_message_id" text;--> statement-breakpoint
ALTER TABLE "message_logs" ADD COLUMN "delivery_status" text;--> statement-breakpoint
ALTER TABLE "message_logs" ADD COLUMN "delivery_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "crm_outbox" ADD CONSTRAINT "crm_outbox_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "crm_outbox_due_idx" ON "crm_outbox" USING btree ("done_at","next_attempt_at");--> statement-breakpoint
CREATE INDEX "message_logs_provider_idx" ON "message_logs" USING btree ("provider_message_id");
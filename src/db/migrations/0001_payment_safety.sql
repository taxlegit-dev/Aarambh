ALTER TABLE "applications" ADD COLUMN "payment_alert" text;--> statement-breakpoint
ALTER TABLE "payment_requests" ADD COLUMN "checked_at" timestamp with time zone;--> statement-breakpoint
-- Keep only the newest open link per payment before enforcing "one open link".
UPDATE "payment_requests" p SET "status" = 'EXPIRED'
WHERE p."status" = 'CREATED' AND EXISTS (
  SELECT 1 FROM "payment_requests" q
  WHERE q."application_id" = p."application_id" AND q."kind" = p."kind" AND q."status" = 'CREATED'
    AND (q."created_at" > p."created_at" OR (q."created_at" = p."created_at" AND q."id" > p."id"))
);--> statement-breakpoint
CREATE UNIQUE INDEX "payment_requests_one_open_uq" ON "payment_requests" USING btree ("application_id","kind") WHERE status = 'CREATED';--> statement-breakpoint
CREATE UNIQUE INDEX "payment_requests_rzp_payment_uq" ON "payment_requests" USING btree ("razorpay_payment_id");
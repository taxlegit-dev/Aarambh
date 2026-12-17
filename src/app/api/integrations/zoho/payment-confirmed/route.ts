import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { applications } from "@/db/schema";
import { notFound } from "@/lib/errors";
import { handle } from "@/lib/http";
import { recordRejectedEvent } from "@/services/webhooks";
import { assertZohoSecret, readZohoBody } from "@/lib/zoho-auth";
import { confirmPayment } from "@/services/payments";

// Zoho workflow rule "payment field set to Paid" (QR / bank payments that sales confirmed by hand).
const body = z.object({
  dealId: z.preprocess((v) => (typeof v === "number" ? String(v) : v), z.string().trim().min(1).max(64)),
  // "Booking", "booking", "ADVANCE"…; also accepts "50%" / "Balance" as Zoho picklists often name them
  kind: z.preprocess((v) => {
    const k = String(v ?? "").trim().toUpperCase();
    return k === "50%" ? "ADVANCE" : k === "BALANCE" ? "FINAL" : k;
  }, z.enum(["BOOKING", "ADVANCE", "FINAL"], { message: "kind must be BOOKING, ADVANCE or FINAL" })),
  reference: z.string().trim().max(100).optional(),
});

export const POST = handle(async (req: Request) => {
  assertZohoSecret(req);
  const raw = await readZohoBody(req);
  const parsed = body.safeParse(raw);
  if (!parsed.success) {
    const error = parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
    await recordRejectedEvent("zoho.payment_confirmed", raw, error);
    return NextResponse.json({ error, code: "INVALID" }, { status: 400 });
  }
  const b = parsed.data;
  const [app] = await getDb().select({ id: applications.id }).from(applications).where(eq(applications.zohoDealId, b.dealId));
  if (!app) {
    await recordRejectedEvent("zoho.payment_confirmed", raw, `No application for deal ${b.dealId}`);
    throw notFound("No application for this deal");
  }
  const res = await confirmPayment({ applicationId: app.id, kind: b.kind, method: "MANUAL", actor: { type: "ZOHO" }, manualReference: b.reference });
  return NextResponse.json({ ok: true, alreadyPaid: res.alreadyPaid });
});

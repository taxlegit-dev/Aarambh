import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { applications } from "@/db/schema";
import { notFound } from "@/lib/errors";
import { handle } from "@/lib/http";
import { assertZohoSecret } from "@/lib/zoho-auth";
import { confirmPayment } from "@/services/payments";

// Zoho workflow rule "payment field set to Paid" (QR / bank payments that sales confirmed by hand).
const body = z.object({
  dealId: z.string().min(1).max(64),
  kind: z.enum(["BOOKING", "ADVANCE", "FINAL"]),
  reference: z.string().max(100).optional(),
});

export const POST = handle(async (req: Request) => {
  assertZohoSecret(req);
  const b = body.parse(await req.json());
  const [app] = await getDb().select({ id: applications.id }).from(applications).where(eq(applications.zohoDealId, b.dealId));
  if (!app) throw notFound("No application for this deal");
  const res = await confirmPayment({ applicationId: app.id, kind: b.kind, method: "MANUAL", actor: { type: "ZOHO" }, manualReference: b.reference });
  return NextResponse.json({ ok: true, alreadyPaid: res.alreadyPaid });
});

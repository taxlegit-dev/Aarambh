import { NextResponse } from "next/server";
import { z } from "zod";
import { handle } from "@/lib/http";
import { assertZohoSecret } from "@/lib/zoho-auth";
import { createApplicationRecord, createApplicationSchema } from "@/services/applications";
import { sendBookingRequest } from "@/services/payments";
import { claimEvent, finishEvent } from "@/services/webhooks";

// Zoho workflow rule "deal created" → creates the application and sends the ₹2,000 request.
// Body (JSON): dealId, clientName, phone, email?, companyType, state, proposedNames (array or comma/semicolon text),
// totalFee (rupees), directorsCount.
const body = z.object({
  dealId: z.string().min(1).max(64),
  clientName: z.string(),
  phone: z.string(),
  email: z.string().optional(),
  companyType: z.string(),
  state: z.string(),
  proposedNames: z.union([z.array(z.string()), z.string()]).transform((v) => (Array.isArray(v) ? v : v.split(/[;,\n]/)).map((s) => s.trim()).filter(Boolean)),
  totalFee: z.coerce.number(),
  directorsCount: z.coerce.number().default(1),
});

export const POST = handle(async (req: Request) => {
  assertZohoSecret(req);
  const b = body.parse(await req.json());
  const claim = await claimEvent("zoho.deal_created", b.dealId, b);
  if (!claim.fresh) return NextResponse.json({ ok: true, duplicate: true });
  try {
    const input = createApplicationSchema.parse({ ...b, totalFeeRupees: b.totalFee, zohoDealId: b.dealId });
    const app = await createApplicationRecord(input, { type: "ZOHO" });
    await sendBookingRequest(app.id);
    await finishEvent(claim.id);
    return NextResponse.json({ ok: true, applicationId: app.id, ref: app.ref });
  } catch (e) {
    await finishEvent(claim.id, e instanceof Error ? e.message : String(e));
    throw e;
  }
});

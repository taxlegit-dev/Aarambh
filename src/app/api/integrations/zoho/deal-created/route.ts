import { NextResponse } from "next/server";
import { z } from "zod";
import { handle } from "@/lib/http";
import { assertZohoSecret, readZohoBody, zohoNumber } from "@/lib/zoho-auth";
import { createApplicationRecord, createApplicationSchema } from "@/services/applications";
import { sendBookingRequest } from "@/services/payments";
import { claimEvent, finishEvent, recordRejectedEvent } from "@/services/webhooks";

// Zoho workflow rule "deal created" → creates the application and sends the ₹2,000 request.
// Body (JSON, form data or URL parameters): dealId, clientName, phone, email?, companyType, state, proposedNames (array or comma/semicolon text),
// totalFee (rupees), directorsCount.
const text = (label: string) => z.preprocess((v) => (typeof v === "number" ? String(v) : v), z.string({ message: `${label} is missing` }).trim().min(1, `${label} is missing`));
const body = z.object({
  dealId: text("dealId").pipe(z.string().max(64)),
  clientName: text("clientName"),
  phone: text("phone"),
  email: z.string().optional(),
  companyType: text("companyType"),
  state: text("state"),
  proposedNames: z.union([z.array(z.string()), z.string()]).transform((v) => (Array.isArray(v) ? v : v.split(/[;,\n]/)).map((s) => s.trim()).filter(Boolean)),
  totalFee: z.preprocess(zohoNumber, z.number({ message: "totalFee is missing or not a number" })),
  directorsCount: z.preprocess((v) => zohoNumber(v) || undefined, z.number().int().default(1)),
});

export const POST = handle(async (req: Request) => {
  assertZohoSecret(req);
  const raw = await readZohoBody(req);
  const parsed = body.safeParse(raw);
  if (!parsed.success) {
    const error = parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
    await recordRejectedEvent("zoho.deal_created", raw, error);
    return NextResponse.json({ error, code: "INVALID" }, { status: 400 });
  }
  const b = parsed.data;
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

import { NextResponse } from "next/server";
import { audit } from "@/services/audit";
import { confirmPayment, findByRazorpayLink, getPayment } from "@/services/payments";
import { verifyRazorpayWebhook } from "@/services/razorpay";
import { claimEvent, finishEvent } from "@/services/webhooks";

type LinkPaidEvent = {
  event: string;
  payload?: {
    payment_link?: { entity?: { id?: string; reference_id?: string; status?: string } };
    payment?: { entity?: { id?: string; amount?: number; status?: string } };
  };
};

// Razorpay → "payment_link.paid": confirms the payment, moves the workflow on and updates Zoho.
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyRazorpayWebhook(raw, req.headers.get("x-razorpay-signature"))) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }
  const body = JSON.parse(raw) as LinkPaidEvent;
  if (body.event !== "payment_link.paid") return NextResponse.json({ ok: true, ignored: body.event });

  const linkId = body.payload?.payment_link?.entity?.id;
  const paymentId = body.payload?.payment?.entity?.id;
  const eventId = req.headers.get("x-razorpay-event-id") ?? `${linkId}:${paymentId}`;
  const claim = await claimEvent("razorpay", eventId, body);
  if (!claim.fresh) return NextResponse.json({ ok: true, duplicate: true });

  try {
    const request =
      (linkId ? await findByRazorpayLink(linkId) : null) ??
      (body.payload?.payment_link?.entity?.reference_id ? await getPayment(body.payload.payment_link.entity.reference_id).catch(() => null) : null);
    if (!request) {
      await finishEvent(claim.id, "No matching payment request");
      return NextResponse.json({ ok: true, unmatched: true });
    }
    const paidAmount = body.payload?.payment?.entity?.amount;
    if (typeof paidAmount === "number" && paidAmount < request.amount) {
      await audit(request.applicationId, { type: "RAZORPAY" }, "payment.amount_mismatch", { expected: request.amount, paid: paidAmount });
      await finishEvent(claim.id, "Amount lower than requested");
      return NextResponse.json({ ok: true, mismatch: true });
    }
    await confirmPayment({
      applicationId: request.applicationId,
      kind: request.kind,
      method: "RAZORPAY_LINK",
      actor: { type: "RAZORPAY" },
      paymentRequestId: request.id,
      razorpayPaymentId: paymentId,
    });
    await finishEvent(claim.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await finishEvent(claim.id, msg);
    console.error("[razorpay webhook]", msg);
    return NextResponse.json({ error: "Processing failed" }, { status: 500 }); // Razorpay will retry
  }
}

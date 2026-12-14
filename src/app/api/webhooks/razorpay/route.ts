import { NextResponse } from "next/server";
import { sha256 } from "@/lib/crypto";
import { syncPaymentLink } from "@/services/payments";
import { toLinkState, verifyRazorpayWebhook, type LinkState } from "@/services/razorpay";
import { claimEvent, finishEvent } from "@/services/webhooks";

export const dynamic = "force-dynamic";

const MAX_BODY = 1_000_000;
const HANDLED = new Set(["payment_link.paid", "payment_link.expired", "payment_link.cancelled"]);

type RazorpayEvent = {
  event?: string;
  payload?: {
    payment_link?: { entity?: unknown };
    payment?: { entity?: { id?: string; status?: string } };
  };
};

// Razorpay → payment link events. Every event is signature-checked, recorded once, and applied
// through syncPaymentLink (amount and currency checked; confirming is idempotent).
// Answers 200 for anything a retry can't fix, so Razorpay never disables the webhook;
// 500 only for temporary failures, which Razorpay retries.
export async function POST(req: Request) {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return NextResponse.json({ error: "Too large" }, { status: 413 });
  const raw = await req.text();
  if (raw.length > MAX_BODY) return NextResponse.json({ error: "Too large" }, { status: 413 });
  if (!verifyRazorpayWebhook(raw, req.headers.get("x-razorpay-signature"))) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let body: RazorpayEvent;
  try {
    body = JSON.parse(raw) as RazorpayEvent;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!body.event || !HANDLED.has(body.event)) return NextResponse.json({ ok: true, ignored: body.event ?? null });

  const eventId = req.headers.get("x-razorpay-event-id") ?? `sha256:${sha256(raw)}`;
  const claim = await claimEvent("razorpay", eventId, body);
  if (!claim.fresh) return NextResponse.json({ ok: true, duplicate: true });

  let state: LinkState;
  try {
    state = toLinkState(body.payload?.payment_link?.entity, body.payload?.payment?.entity);
  } catch {
    await finishEvent(claim.id, "Unreadable payment_link entity", false);
    return NextResponse.json({ ok: true, unreadable: true });
  }

  try {
    const { outcome } = await syncPaymentLink(state);
    // "unmatched": a link from another app on the same Razorpay account. Not an error.
    await finishEvent(claim.id, outcome === "unmatched" ? "No matching payment request" : outcome === "mismatch" ? "Amount or currency mismatch" : undefined, false);
    return NextResponse.json({ ok: true, outcome });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await finishEvent(claim.id, msg); // stays open: Razorpay's retry runs it again
    console.error("[razorpay webhook]", msg);
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
}

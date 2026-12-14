import type { Metadata } from "next";
import { AutoRefresh } from "@/components/client/AutoRefresh";
import { LinkButton } from "@/components/ui";
import type { PaymentRequest } from "@/db/schema";
import { formatINR } from "@/lib/money";
import { rateLimit } from "@/lib/rate-limit";
import { findByRazorpayLink, findPaid, getPayment, PAYMENT_LABEL, payUrl, receiptUrl, verifyReturn, type SyncOutcome } from "@/services/payments";
import { PayStatus } from "../PayStatus";

export const metadata: Metadata = { title: "Payment status", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

type Query = {
  razorpay_payment_id?: string;
  razorpay_payment_link_id?: string;
  razorpay_payment_link_reference_id?: string;
  razorpay_payment_link_status?: string;
  razorpay_signature?: string;
};

const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 100) : "");

// Razorpay sends the client here after paying. Public (the client may not be signed in).
// The query is trusted only after its signature checks out, and the status is then read from
// Razorpay's API, so a hand-made URL can never mark anything paid.
export default async function PayReturnPage({ searchParams }: { searchParams: Promise<Query> }) {
  const sp = await searchParams;
  const q = {
    linkId: str(sp.razorpay_payment_link_id),
    referenceId: str(sp.razorpay_payment_link_reference_id),
    status: str(sp.razorpay_payment_link_status),
    paymentId: str(sp.razorpay_payment_id),
    signature: str(sp.razorpay_signature),
  };
  if (!q.linkId || !q.signature) return <Unverified />;

  let outcome: SyncOutcome | "unavailable" = "unavailable";
  let request: PaymentRequest | null = null;
  // Each refresh asks Razorpay again; capped so the page can't be used to flood their API.
  if (rateLimit(`pay-return:${q.linkId}`, 60, 10 * 60_000).ok) {
    try {
      const r = await verifyReturn(q);
      if (!r.valid) return <Unverified />;
      outcome = r.outcome;
      request = r.request;
    } catch (e) {
      console.warn("[pay/return]", e instanceof Error ? e.message : e); // Razorpay unreachable: show what we know
    }
  }
  if (outcome === "unavailable") {
    request = await findByRazorpayLink(q.linkId);
    if (!request) return <Unverified />;
  }
  if (!request) return <Unverified />;
  request = await getPayment(request.id);
  const label = PAYMENT_LABEL[request.kind];
  const paid = request.status === "PAID" ? request : await findPaid(request.applicationId, request.kind);

  if (outcome === "duplicate") {
    return (
      <PayStatus tone="warning" title="Payment received, but it was already paid">
        <p>
          We received this payment, but your {label.toLowerCase()} had already been paid. Our team has been alerted and will refund the extra amount to you. You
          don&apos;t need to do anything.
        </p>
      </PayStatus>
    );
  }
  if (paid) {
    return (
      <PayStatus tone="success" title="Payment received" footer={<LinkButton href={receiptUrl(paid.id)} external full>Download receipt</LinkButton>}>
        <p>
          Thank you. We have received your {label.toLowerCase()} of <strong>{formatINR(paid.amount)}</strong>. Your receipt has also been sent on WhatsApp.
        </p>
      </PayStatus>
    );
  }
  if (outcome === "mismatch") {
    return (
      <PayStatus tone="warning" title="We're checking your payment">
        <p>Your payment didn&apos;t match the amount due, so our team is checking it. They&apos;ll contact you shortly. Please don&apos;t pay again.</p>
      </PayStatus>
    );
  }
  if (request.status === "EXPIRED" || request.status === "CANCELLED") {
    return (
      <PayStatus tone="error" title="This payment link has expired" footer={<LinkButton href={payUrl(request.applicationId, request.kind)} full>Get a new payment link</LinkButton>}>
        <p>No money was taken through this link. Use the button below to pay {formatINR(request.amount)}.</p>
      </PayStatus>
    );
  }
  return (
    <PayStatus tone="pending" title="Confirming your payment">
      <AutoRefresh seconds={10} />
      <p>This usually takes a few seconds and this page updates by itself. Please don&apos;t pay again.</p>
      <p className="text-xs text-gray-500">If your bank shows the money as debited, it will be confirmed automatically and you&apos;ll get a receipt on WhatsApp.</p>
    </PayStatus>
  );
}

function Unverified() {
  return (
    <PayStatus tone="pending" title="Thank you">
      <p>If you completed the payment, it will be confirmed automatically and you&apos;ll receive a receipt on WhatsApp within a few minutes.</p>
    </PayStatus>
  );
}

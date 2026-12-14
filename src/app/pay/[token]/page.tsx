import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { LinkButton } from "@/components/ui";
import { AppError } from "@/lib/errors";
import { formatINR } from "@/lib/money";
import { rateLimit } from "@/lib/rate-limit";
import { getApplicationWithClient } from "@/services/applications";
import { ensureActivePayment, findPaid, PAYABLE_STAGES, PAYMENT_LABEL, parsePayToken, receiptUrl } from "@/services/payments";
import { PayStatus } from "../PayStatus";

export const metadata: Metadata = { title: "Payment", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

// The link sent on WhatsApp. It never goes stale: paid → "already paid"; otherwise a redirect to the
// current Razorpay link, with a fresh one created if the last one expired. Signed, so it can't be guessed.
export default async function PayPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const parsed = parsePayToken(token);
  if (!parsed) notFound();

  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  if (!rateLimit(`pay:${ip}`, 60, 10 * 60_000).ok) {
    return <PayStatus tone="warning" title="Too many attempts">Please wait a few minutes and open the link again.</PayStatus>;
  }

  const found = await getApplicationWithClient(parsed.applicationId).catch(() => null);
  if (!found) notFound();
  const { app } = found;
  const label = PAYMENT_LABEL[parsed.kind];

  const paid = await findPaid(app.id, parsed.kind);
  if (paid) {
    return (
      <PayStatus tone="success" title="Already paid" footer={<LinkButton href={receiptUrl(paid.id)} external full>Download receipt</LinkButton>}>
        <p>
          We have received your {label.toLowerCase()} of <strong>{formatINR(paid.amount)}</strong>. You don&apos;t need to pay again.
        </p>
      </PayStatus>
    );
  }
  if (app.stage === "CANCELLED") {
    return <PayStatus tone="error" title="This registration is closed">Please contact your TaxLegit advisor.</PayStatus>;
  }
  if (!PAYABLE_STAGES[parsed.kind].includes(app.stage)) {
    return <PayStatus tone="warning" title="Nothing to pay right now">This payment isn&apos;t due at this stage. We&apos;ll message you on WhatsApp when it is.</PayStatus>;
  }

  let url: string;
  try {
    const active = await ensureActivePayment(app.id, parsed.kind);
    if ("paid" in active) redirect(`/pay/${token}`);
    url = active.request.shortUrl!;
  } catch (e) {
    if (!(e instanceof AppError)) throw e; // includes Next's redirect signal
    return (
      <PayStatus tone="error" title="The payment page isn't available right now">
        <p>{e.message}</p>
      </PayStatus>
    );
  }
  redirect(url);
}

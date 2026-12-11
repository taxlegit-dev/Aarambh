import { CreditCard, QrCode } from "lucide-react";
import { Badge, Card, LinkButton } from "@/components/ui";
import { formatINR } from "@/lib/money";

export type PayLine = { label: string; amount: number; tone?: "paid" | "due" | "later" };

/** Amount due with the Razorpay link, the optional company UPI QR, and a fee summary. */
export function PaymentCard({
  title,
  amount,
  payUrl,
  lines,
  qrUrl,
  upiId,
  error,
}: {
  title: string;
  amount: number;
  payUrl: string | null;
  lines?: PayLine[];
  qrUrl?: string | null;
  upiId?: string | null;
  error?: string | null;
}) {
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <p className="text-sm font-semibold text-gray-600">{title}</p>
          <p className="text-3xl font-bold text-gray-900">{formatINR(amount)}</p>
        </div>
        <Badge tone="warning">Due now</Badge>
      </div>

      {lines && lines.length > 0 && (
        <dl className="flex flex-col divide-y divide-gray-100 rounded-xl bg-gray-50 px-4 text-sm">
          {lines.map((l) => (
            <div key={l.label} className="flex justify-between gap-3 py-2.5">
              <dt className="text-gray-600">{l.label}</dt>
              <dd className={l.tone === "paid" ? "font-semibold text-success" : l.tone === "due" ? "font-semibold text-gray-900" : "text-gray-600"}>
                {l.tone === "paid" ? `${formatINR(l.amount)} paid` : formatINR(l.amount)}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {payUrl ? (
        <LinkButton href={payUrl} external full>
          <CreditCard size={20} aria-hidden /> Pay {formatINR(amount)} on Razorpay
        </LinkButton>
      ) : (
        <p className="rounded-lg bg-warning-soft p-3 text-sm text-gray-900">{error ?? "The online payment link isn't available right now. You can pay by UPI QR below."}</p>
      )}
      {payUrl && <p className="text-xs text-gray-600">UPI, cards or net banking. Payments through this link are confirmed automatically.</p>}

      {qrUrl && (
        <details className="group rounded-xl border border-gray-200 p-4">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold text-brand">
            <QrCode size={18} aria-hidden /> Pay by scanning our UPI QR instead
          </summary>
          <div className="mt-3 flex flex-col items-center gap-2 text-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qrUrl} alt="TaxLegit UPI QR code" width={200} height={200} className="rounded-lg border border-gray-200" />
            {upiId && <p className="text-sm font-semibold">UPI ID: {upiId}</p>}
            <p className="text-xs text-gray-600">
              QR payments are confirmed by our team (usually within a few working hours). Send the payment screenshot or UTR number to your advisor.
            </p>
          </div>
        </details>
      )}
    </Card>
  );
}

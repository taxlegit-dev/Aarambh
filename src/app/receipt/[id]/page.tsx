import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Logo } from "@/components/ui";
import { verifySignedValue } from "@/lib/crypto";
import { formatINR } from "@/lib/money";
import { getApplicationWithClient } from "@/services/applications";
import { getPayment, PAYMENT_LABEL } from "@/services/payments";
import { PrintButton } from "./PrintButton";

export const metadata: Metadata = { title: "Payment receipt" };
export const dynamic = "force-dynamic";

// Public, but only with the signature sent in the WhatsApp message.
export default async function ReceiptPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ s?: string }> }) {
  const { id } = await params;
  const { s } = await searchParams;
  if (!s || !verifySignedValue(id, s)) notFound();
  const payment = await getPayment(id).catch(() => null);
  if (!payment || payment.status !== "PAID" || !payment.paidAt) notFound();
  const { app, client } = await getApplicationWithClient(payment.applicationId);
  const rows: [string, string][] = [
    ["Receipt no.", `${app.ref}-${payment.kind.charAt(0)}${payment.id.slice(-6).toUpperCase()}`],
    ["Date", payment.paidAt.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" })],
    ["Received from", client.name],
    ["Towards", `${PAYMENT_LABEL[payment.kind]} – registration of ${app.approvedName ?? app.proposedNames[0] ?? "company"}`],
    ["Payment mode", payment.method === "RAZORPAY_LINK" ? `Razorpay${payment.razorpayPaymentId ? ` (${payment.razorpayPaymentId})` : ""}` : `UPI / bank transfer${payment.manualReference ? ` (ref ${payment.manualReference})` : ""}`],
  ];
  return (
    <main className="mx-auto flex max-w-xl flex-col gap-6 px-4 py-10 print:py-0">
      <div className="flex items-center justify-between">
        <Logo />
        <PrintButton />
      </div>
      <section className="flex flex-col gap-5 rounded-2xl border border-gray-200 bg-white p-6">
        <div>
          <h1 className="text-xl font-bold">Payment receipt</h1>
          <p className="text-sm text-gray-600">TaxLegit Consulting Private Limited</p>
        </div>
        <dl className="flex flex-col divide-y divide-gray-100 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 py-2.5">
              <dt className="text-gray-600">{k}</dt>
              <dd className="text-right font-medium">{v}</dd>
            </div>
          ))}
          <div className="flex justify-between gap-4 py-3 text-base">
            <dt className="font-semibold">Amount received</dt>
            <dd className="font-bold">{formatINR(payment.amount)}</dd>
          </div>
        </dl>
        <p className="text-xs text-gray-500">This is a payment acknowledgement. A tax invoice is issued separately where applicable.</p>
      </section>
    </main>
  );
}

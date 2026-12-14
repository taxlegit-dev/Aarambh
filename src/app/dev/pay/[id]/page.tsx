import { notFound, redirect } from "next/navigation";
import { Card, Logo } from "@/components/ui";
import { devToolsEnabled } from "@/lib/env";
import { formatINR } from "@/lib/money";
import { confirmPayment, getPayment, PAYMENT_LABEL, payUrl } from "@/services/payments";

export const dynamic = "force-dynamic";

// Local/staging only: stands in for the Razorpay payment page when no Razorpay keys are set.
export default async function DevPayPage({ params }: { params: Promise<{ id: string }> }) {
  if (!devToolsEnabled()) notFound();
  const { id } = await params;
  const p = await getPayment(id).catch(() => null);
  if (!p) notFound();

  async function pay() {
    "use server";
    if (!devToolsEnabled()) notFound();
    const payment = await getPayment(id);
    await confirmPayment({
      applicationId: payment.applicationId,
      kind: payment.kind,
      method: "RAZORPAY_LINK",
      actor: { type: "RAZORPAY" },
      paymentRequestId: payment.id,
      razorpayPaymentId: `pay_TEST${Date.now()}`,
    });
    redirect(payUrl(payment.applicationId, payment.kind)); // shows "payment received" without needing a login
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-4">
      <Logo />
      <Card className="flex flex-col gap-4">
        <p className="rounded-lg bg-warning-soft p-3 text-sm font-semibold text-warning">Test payment page (DEV_TOOLS=1). Not shown in production.</p>
        <p className="text-sm text-gray-600">{PAYMENT_LABEL[p.kind]}</p>
        <p className="text-3xl font-bold">{formatINR(p.amount)}</p>
        <p className="text-sm">Status: {p.status}</p>
        {p.status === "CREATED" && (
          <form action={pay}>
            <button type="submit" className="h-12 w-full rounded-lg bg-success font-semibold text-white">
              Simulate successful payment
            </button>
          </form>
        )}
      </Card>
    </main>
  );
}

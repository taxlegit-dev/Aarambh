import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CheckCircle2, Clock, FileText, Lock, PartyPopper, XCircle } from "lucide-react";
import { AutoRefresh } from "@/components/client/AutoRefresh";
import { NewNamesForm } from "@/components/client/NewNamesForm";
import { PaymentCard } from "@/components/client/PaymentCard";
import { Timeline, type Step } from "@/components/client/Timeline";
import { Badge, Banner, Card, LinkButton, PageTitle } from "@/components/ui";
import type { PaymentKind, Stage } from "@/db/schema";
import { DOC_INFO } from "@/domain/checklist";
import { requireClientPage } from "@/lib/auth";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { formatINR } from "@/lib/money";
import { feeSplitFor, loadApplicationBundle, type ApplicationBundle } from "@/services/applications";
import { ensureActivePayment, receiptUrl } from "@/services/payments";

export const metadata: Metadata = { title: "My registration" };
export const dynamic = "force-dynamic";

const JOURNEY: { title: string; stages: Stage[] }[] = [
  { title: "Booking payment (₹2,000)", stages: ["BOOKING_PENDING"] },
  { title: "Company name application", stages: ["NAME_PENDING", "NAME_APPLIED", "NAME_REJECTED"] },
  { title: "50% payment unlocks your portal", stages: ["ADVANCE_PENDING"] },
  { title: "Company details and documents", stages: ["ONBOARDING"] },
  { title: "Document check by our team", stages: ["DOCS_COMPLETE"] },
  { title: "Incorporation with MCA", stages: ["VERIFIED", "COMPLETED"] },
];

function journey(stage: Stage): Step[] {
  const at = JOURNEY.findIndex((j) => j.stages.includes(stage));
  return JOURNEY.map((j, i) => ({
    title: j.title,
    state: stage === "COMPLETED" || i < at ? "done" : i === at ? "now" : "next",
  }));
}

async function activeLink(applicationId: string, kind: PaymentKind) {
  try {
    const r = await ensureActivePayment(applicationId, kind, { notifyOnReissue: true });
    if (r && "request" in r) return { url: r.request.shortUrl, error: null };
    return { url: null, error: null };
  } catch (e) {
    return { url: null, error: e instanceof AppError ? e.message : "The payment link isn't available right now." };
  }
}

export default async function ClientHome({ searchParams }: { searchParams: Promise<{ paid?: string }> }) {
  const session = await requireClientPage();
  const { paid } = await searchParams;
  const b = await loadApplicationBundle(session.applicationId);
  const { app } = b;

  if (app.stage === "ONBOARDING") redirect(app.detailsDoneAt ? "/app/documents" : "/app/details");

  const company = app.approvedName ?? app.proposedNames[0] ?? "your company";
  const firstName = b.client.name.split(" ")[0];

  return (
    <>
      <PageTitle title={`Hi ${firstName}`} subtitle={<>Registration of <strong className="text-gray-900">{company}</strong> · Ref {app.ref}</>} />
      {paid && !["ONBOARDING", "DOCS_COMPLETE", "VERIFIED", "COMPLETED"].includes(app.stage) && app.stage !== "NAME_PENDING" && (
        <Banner tone="brand" role="status" icon={<Clock size={20} className="text-brand" />} title="Payment received, confirming it">
          This page updates by itself in a few seconds. You don&apos;t need to pay again.
        </Banner>
      )}
      <StageView b={b} />
      <Card>
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-500">Your progress</h2>
        <Timeline steps={journey(app.stage)} />
      </Card>
    </>
  );
}

async function StageView({ b }: { b: ApplicationBundle }) {
  const { app, payments } = b;
  const split = feeSplitFor(app);
  const e = env();
  const paidOf = (k: PaymentKind) => payments.find((p) => p.kind === k && p.status === "PAID");

  switch (app.stage) {
    case "BOOKING_PENDING": {
      const link = await activeLink(app.id, "BOOKING");
      return (
        <>
          <AutoRefresh />
          <PaymentCard
            title="Booking amount to start your name application"
            amount={split.booking}
            payUrl={link.url}
            error={link.error}
            qrUrl={e.STATIC_UPI_QR_URL || null}
            upiId={e.STATIC_UPI_ID}
            lines={[
              { label: "Total fee", amount: split.total, tone: "later" },
              { label: "Booking now", amount: split.booking, tone: "due" },
            ]}
          />
          <ProposedNames names={app.proposedNames} />
        </>
      );
    }

    case "NAME_PENDING":
    case "NAME_APPLIED": {
      const booking = paidOf("BOOKING");
      return (
        <>
          <Banner tone="success" role="status" icon={<CheckCircle2 size={20} className="text-success" />} title="Booking payment received">
            {booking && (
              <a href={receiptUrl(booking.id)} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand underline">
                Download receipt
              </a>
            )}
          </Banner>
          <Card className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">Company name application</h2>
              <Badge tone="brand">{app.stage === "NAME_APPLIED" ? "Filed with MCA" : "Preparing"}</Badge>
            </div>
            <p className="text-sm text-gray-600">
              {app.stage === "NAME_APPLIED"
                ? "We have applied to the Ministry of Corporate Affairs. Approval usually takes 2–4 working days. We'll message you on WhatsApp."
                : "Our team is preparing your name application. We'll message you on WhatsApp when it's filed."}
            </p>
            <ProposedNames names={app.proposedNames} bare />
          </Card>
        </>
      );
    }

    case "NAME_REJECTED":
      return (
        <Card className="flex flex-col gap-4">
          <div className="flex items-start gap-3">
            <XCircle className="mt-0.5 shrink-0 text-danger" size={22} aria-hidden />
            <div className="flex flex-col gap-1">
              <h2 className="text-lg font-semibold">The name wasn&apos;t approved</h2>
              <p className="text-sm text-gray-600">{app.nameNote ?? "MCA did not approve the proposed name."} Please suggest new names and we&apos;ll apply again. There&apos;s no extra charge.</p>
            </div>
          </div>
          <NewNamesForm />
          <p className="text-xs text-gray-600">Tip: use a unique word that describes your business, and avoid names of existing companies or brands.</p>
        </Card>
      );

    case "ADVANCE_PENDING": {
      const link = await activeLink(app.id, "ADVANCE");
      return (
        <>
          <AutoRefresh />
          <Card className="flex items-center gap-4">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-brand-soft">
              <Lock className="text-brand" size={24} aria-hidden />
            </span>
            <div className="flex flex-col gap-0.5">
              <h2 className="text-lg font-semibold">Document upload is locked</h2>
              <p className="text-sm text-gray-600">Pay 50% of the fee to unlock it. It opens as soon as the payment is confirmed.</p>
            </div>
          </Card>
          <Banner tone="success" icon={<CheckCircle2 size={20} className="text-success" />}>
            Name approved: <strong>{app.approvedName}</strong>
          </Banner>
          <PaymentCard
            title="50% of the fee"
            amount={split.advance}
            payUrl={link.url}
            error={link.error}
            qrUrl={e.STATIC_UPI_QR_URL || null}
            upiId={e.STATIC_UPI_ID}
            lines={[
              { label: "Total fee", amount: split.total, tone: "later" },
              { label: "Booking", amount: split.booking, tone: "paid" },
              { label: "Due now (50%)", amount: split.advance, tone: "due" },
              { label: "Balance, later", amount: split.final, tone: "later" },
            ]}
          />
          <Card>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-500">Unlocks after payment</h2>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {Object.values(DOC_INFO).map((d) => (
                <li key={d.label} className="flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-2.5 text-sm text-gray-600">
                  <Lock size={14} aria-hidden /> {d.label}
                </li>
              ))}
            </ul>
          </Card>
        </>
      );
    }

    case "DOCS_COMPLETE":
    case "VERIFIED":
    case "COMPLETED": {
      const finalDue = payments.find((p) => p.kind === "FINAL" && p.status === "CREATED");
      const finalPaid = paidOf("FINAL");
      const finalLink = finalDue ? await activeLink(app.id, "FINAL") : null;
      return (
        <>
          <Card className="flex flex-col items-center gap-3 py-8 text-center">
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-success-soft">
              {app.stage === "COMPLETED" ? <PartyPopper className="text-success" size={32} aria-hidden /> : <CheckCircle2 className="text-success" size={34} aria-hidden />}
            </span>
            <h2 className="text-xl font-bold">
              {app.stage === "COMPLETED" ? "Your company is registered" : app.stage === "VERIFIED" ? "Documents verified" : "All documents received"}
            </h2>
            <p className="max-w-md text-[15px] text-gray-600">
              {app.stage === "DOCS_COMPLETE"
                ? "Our team checks them within 1 working day. If anything needs fixing, we'll WhatsApp you a link straight to it."
                : app.stage === "VERIFIED"
                  ? "We're preparing your incorporation filing (SPICe+). We'll message you at each step."
                  : "Congratulations! Your advisor will share the certificate of incorporation, PAN and TAN."}
            </p>
            <LinkButton href="/app/documents" variant="secondary" size="sm">
              <FileText size={18} aria-hidden /> View my documents
            </LinkButton>
          </Card>
          {finalDue && finalLink && (
            <PaymentCard title="Balance fee" amount={finalDue.amount} payUrl={finalLink.url} error={finalLink.error} qrUrl={e.STATIC_UPI_QR_URL || null} upiId={e.STATIC_UPI_ID} />
          )}
          {finalPaid && (
            <Banner tone="success" icon={<CheckCircle2 size={20} className="text-success" />} title="Fee fully paid">
              <a href={receiptUrl(finalPaid.id)} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand underline">
                Download receipt for {formatINR(finalPaid.amount)}
              </a>
            </Banner>
          )}
        </>
      );
    }

    case "CANCELLED":
      return (
        <Banner tone="neutral" title="This registration is closed">
          Please contact your TaxLegit advisor if you have any questions.
        </Banner>
      );

    default:
      return null;
  }
}

function ProposedNames({ names, bare }: { names: string[]; bare?: boolean }) {
  const list = (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-semibold text-gray-800">Your proposed names</p>
      <ol className="list-decimal pl-5 text-sm text-gray-700">
        {names.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ol>
    </div>
  );
  if (bare) return list;
  return (
    <Card>
      {list}
      <p className="mt-3 text-xs text-gray-600">
        Want to change a name? <Link className="font-semibold text-brand" href="/app/account">Contact your advisor</Link> before paying.
      </p>
    </Card>
  );
}

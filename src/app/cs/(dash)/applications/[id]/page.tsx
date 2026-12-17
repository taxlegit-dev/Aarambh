import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import { AlertTriangle, Download, Eye, PhoneCall } from "lucide-react";
import { ActionForm } from "@/components/cs/ActionForm";
import { Badge, Banner, Card, Input, Textarea } from "@/components/ui";
import { getDb } from "@/db";
import { auditLogs, messageLogs, staffUsers, type PaymentKind } from "@/db/schema";
import { DOC_INFO } from "@/domain/checklist";
import { STAGE_LABEL } from "@/domain/stage";
import { requireStaffPage } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { formatINR } from "@/lib/money";
import { formatPhone } from "@/lib/phone";
import { feeSplitFor, loadApplicationBundle } from "@/services/applications";
import { PAYMENT_LABEL } from "@/services/payments";
import {
  approveNameAction,
  assignToMeAction,
  callDoneAction,
  cancelAction,
  completeAction,
  clearPaymentAlertAction,
  confirmPaymentAction,
  nameAppliedAction,
  rejectNameAction,
  reminderAction,
  requestFinalAction,
  resendLinkAction,
  reviewDocAction,
  sendLoginLinkAction,
} from "../../../actions";

export const metadata: Metadata = { title: "Application" };
export const dynamic = "force-dynamic";

const dt = (d: Date | null | undefined) =>
  d ? d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—";

export default async function ApplicationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ created?: string }> }) {
  const staff = await requireStaffPage();
  const { id } = await params;
  const { created } = await searchParams;
  const found = await loadApplicationBundle(id).catch(() => null);
  if (!found) notFound();
  const b = found;
  const { app, client } = b;
  const db = getDb();
  const [events, msgs, csRow] = await Promise.all([
    db.select().from(auditLogs).where(eq(auditLogs.applicationId, id)).orderBy(desc(auditLogs.createdAt)).limit(60),
    db.select().from(messageLogs).where(eq(messageLogs.applicationId, id)).orderBy(desc(messageLogs.createdAt)).limit(40),
    app.assignedCsId ? db.select({ name: staffUsers.name }).from(staffUsers).where(eq(staffUsers.id, app.assignedCsId)) : Promise.resolve([]),
  ]);
  const split = feeSplitFor(app);
  const hid = { applicationId: app.id };
  const paid = (k: PaymentKind) => b.payments.find((p) => p.kind === k && p.status === "PAID");
  const docStage = ["ONBOARDING", "DOCS_COMPLETE", "VERIFIED", "COMPLETED"].includes(app.stage);
  const nameOf = new Map(b.persons.map((p) => [p.id, p.name]));

  const timeline = [
    ...events.map((e) => ({ at: e.createdAt, text: e.action.replace(/[._]/g, " "), who: e.actorType.toLowerCase(), data: e.data })),
    ...msgs.map((m) => ({
      at: m.createdAt,
      text: `WhatsApp ${m.template} → ${m.deliveryStatus ?? m.status.toLowerCase()}${m.error ? ` (${m.error})` : ""}`,
      who: "whatsapp",
      data: null,
    })),
  ].sort((a, b2) => b2.at.getTime() - a.at.getTime());

  return (
    <>
      <div className="text-sm text-gray-600">
        <Link href="/cs" className="font-semibold text-brand">Queue</Link> / {app.ref}
      </div>
      {created && <Banner tone="success" role="status">Application created. The booking link was sent to the client on WhatsApp.</Banner>}

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold">{app.approvedName ?? app.proposedNames[0] ?? "Untitled"}</h1>
            <Badge tone={app.stage === "CANCELLED" ? "danger" : "brand"}>{STAGE_LABEL[app.stage]}</Badge>
          </div>
          <p className="text-sm text-gray-600">
            {client.name} · {formatPhone(client.phone)}
            {client.email ? ` · ${client.email}` : ""} · {app.companyType}, {app.state} · {app.directorsCount} director{app.directorsCount > 1 ? "s" : ""}
            {app.zohoDealId ? ` · Zoho deal ${app.zohoDealId}` : ""} · CS: {csRow[0]?.name ?? "unassigned"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {app.assignedCsId !== staff.staffId && <ActionForm action={assignToMeAction} hidden={hid} submit="Assign to me" variant="secondary" />}
          <ActionForm action={sendLoginLinkAction} hidden={hid} submit="Send login link" variant="secondary" />
          {docStage && (
            <a href={`/api/cs/applications/${app.id}/zip`} className="inline-flex h-10 items-center gap-2 rounded-lg border-2 border-brand bg-white px-4 text-sm font-semibold text-brand hover:bg-brand-soft">
              <Download size={16} aria-hidden /> Download all (ZIP)
            </a>
          )}
        </div>
      </div>

      {app.paymentAlert && (
        <Banner tone="danger" role="alert" icon={<PhoneCall size={20} className="text-danger" />} title="Payment needs attention">
          {app.paymentAlert}
          <ActionForm action={clearPaymentAlertAction} hidden={hid} submit="Mark resolved" variant="secondary" className="mt-2 max-w-md" confirm="Mark this payment issue as resolved?" />
        </Banner>
      )}

      {app.needsCall && !app.paymentAlert && (
        <Banner tone="danger" role="alert" icon={<PhoneCall size={20} className="text-danger" />} title="Please call the client">
          {client.whatsappOptOutAt
            ? `The client replied STOP on WhatsApp (${client.whatsappOptOutAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}), so automatic reminders are off. Please call them.`
            : app.stage === "BOOKING_PENDING"
              ? "3 booking reminders sent without payment."
              : "4 document reminders sent and documents are still pending."}
          <ActionForm action={callDoneAction} hidden={hid} submit="Log call" variant="secondary" className="mt-2 max-w-md">
            <Input name="note" placeholder="What did the client say?" aria-label="Call note" required />
          </ActionForm>
        </Banner>
      )}

      <div className="flex flex-wrap items-start gap-5">
        <div className="flex min-w-0 flex-[2_1_520px] flex-col gap-5">
          <NextStep />
          {docStage && <Documents />}
        </div>
        <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-5">
          <Payments />
          <Reminders />
          {app.details && <Details />}
          {staff.role === "ADMIN" && app.stage !== "CANCELLED" && app.stage !== "COMPLETED" && (
            <Card className="flex flex-col gap-2">
              <h2 className="font-semibold text-danger">Cancel application</h2>
              <ActionForm action={cancelAction} hidden={hid} submit="Cancel application" variant="danger" confirm="Cancel this application? Reminders stop and the client sees it as closed.">
                <Input name="reason" placeholder="Reason" aria-label="Reason" required />
              </ActionForm>
            </Card>
          )}
        </div>
      </div>

      <Card>
        <h2 className="mb-3 font-semibold">Activity</h2>
        <ol className="flex flex-col divide-y divide-gray-100 text-sm">
          {timeline.map((t, i) => (
            <li key={i} className="flex gap-4 py-2">
              <span className="w-32 shrink-0 text-xs text-gray-500">{dt(t.at)}</span>
              <span className="min-w-0 flex-1">
                <span className="font-medium capitalize">{t.text}</span> <span className="text-xs text-gray-500">by {t.who}</span>
                {t.data ? <span className="block truncate text-xs text-gray-500">{JSON.stringify(t.data)}</span> : null}
              </span>
            </li>
          ))}
        </ol>
      </Card>
    </>
  );

  function NextStep() {
    switch (app.stage) {
      case "BOOKING_PENDING":
        return (
          <Card className="flex flex-col gap-3">
            <h2 className="font-semibold">Waiting for the booking payment ({formatINR(split.booking)})</h2>
            <p className="text-sm text-gray-600">Payments through the Razorpay link are confirmed automatically. Record UPI QR / bank payments here.</p>
            <ManualPayment kind="BOOKING" />
          </Card>
        );
      case "NAME_PENDING":
        return (
          <Card className="flex flex-col gap-3">
            <h2 className="font-semibold">File the name application{app.nameAttempts > 1 ? ` (attempt ${app.nameAttempts})` : ""}</h2>
            <Names />
            <ActionForm action={nameAppliedAction} hidden={hid} submit="Mark as applied with MCA" />
          </Card>
        );
      case "NAME_APPLIED":
        return (
          <Card className="flex flex-col gap-4">
            <h2 className="font-semibold">MCA decision</h2>
            <Names />
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <ActionForm action={approveNameAction} hidden={hid} submit="Name approved" variant="success" confirm="This creates the client's login and sends the 50% payment request. Continue?">
                <label className="text-sm font-semibold" htmlFor="approvedName">Approved name</label>
                <Input id="approvedName" name="approvedName" defaultValue={app.proposedNames[0] ?? ""} required />
              </ActionForm>
              <ActionForm action={rejectNameAction} hidden={hid} submit="Name rejected" variant="danger">
                <label className="text-sm font-semibold" htmlFor="reason">Reason (sent to the client)</label>
                <Input id="reason" name="reason" placeholder="e.g. Too similar to an existing company" required />
              </ActionForm>
            </div>
          </Card>
        );
      case "NAME_REJECTED":
        return (
          <Card className="flex flex-col gap-2">
            <h2 className="font-semibold">Waiting for new names from the client</h2>
            <p className="text-sm text-gray-600">They were asked on WhatsApp ({app.nameNote}). The new names will appear here and the application moves to &ldquo;Name to file&rdquo;.</p>
          </Card>
        );
      case "ADVANCE_PENDING":
        return (
          <Card className="flex flex-col gap-3">
            <h2 className="font-semibold">Portal locked: waiting for 50% ({formatINR(split.advance)})</h2>
            <p className="text-sm text-gray-600">Razorpay link payments unlock the portal automatically. Record QR / bank payments here to unlock it.</p>
            <ManualPayment kind="ADVANCE" />
          </Card>
        );
      case "ONBOARDING":
        return (
          <Banner tone="warning" title={`${app.docsPending} document${app.docsPending === 1 ? "" : "s"} still pending`}>
            The client is uploading. Review what has arrived below; reminders handle the rest.
          </Banner>
        );
      case "DOCS_COMPLETE":
        return <Banner tone="brand" title="All documents received: ready for review">Verify each document below, or return it with a reason.</Banner>;
      case "VERIFIED":
        return (
          <Card className="flex flex-col gap-3">
            <h2 className="font-semibold">Documents verified: file incorporation (SPICe+)</h2>
            <div className="flex flex-wrap gap-3">
              {!paid("FINAL") && <ActionForm action={requestFinalAction} hidden={hid} submit={`Request balance ${formatINR(split.final)}`} variant="secondary" />}
              <ActionForm action={completeAction} hidden={hid} submit="Mark incorporation completed" variant="success" confirm="Mark this company as incorporated?" />
            </div>
          </Card>
        );
      default:
        return null;
    }
  }

  function Names() {
    return (
      <ol className="list-decimal rounded-lg bg-gray-50 py-3 pl-8 pr-3 text-sm">
        {app.proposedNames.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ol>
    );
  }

  function ManualPayment({ kind }: { kind: PaymentKind }) {
    return (
      <div className="flex flex-wrap items-end gap-3">
        <ActionForm action={confirmPaymentAction} hidden={{ ...hid, kind }} submit="Record payment received" variant="success" className="min-w-[260px] flex-1" confirm={`Record ${PAYMENT_LABEL[kind]} as received? The client is notified.`}>
          <label className="text-sm font-semibold" htmlFor={`ref-${kind}`}>UTR / UPI reference</label>
          <Input id={`ref-${kind}`} name="reference" required />
        </ActionForm>
        <ActionForm action={resendLinkAction} hidden={{ ...hid, kind }} submit="Resend payment link" variant="secondary" />
      </div>
    );
  }

  function Payments() {
    const kinds: PaymentKind[] = ["BOOKING", "ADVANCE", "FINAL"];
    return (
      <Card className="flex flex-col gap-3">
        <h2 className="font-semibold">Payments · total {formatINR(split.total)}</h2>
        <ul className="flex flex-col divide-y divide-gray-100 text-sm">
          {kinds.map((k) => {
            const p = paid(k);
            const open = b.payments.find((x) => x.kind === k && x.status === "CREATED");
            const amount = k === "BOOKING" ? split.booking : k === "ADVANCE" ? split.advance : split.final;
            return (
              <li key={k} className="flex flex-col gap-0.5 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{PAYMENT_LABEL[k]}</span>
                  <span className="font-semibold">{formatINR(amount)}</span>
                </div>
                <span className="text-xs text-gray-600">
                  {p
                    ? `Paid ${dt(p.paidAt)} · ${p.method === "RAZORPAY_LINK" ? `Razorpay ${p.razorpayPaymentId ?? ""}` : `Manual, ref ${p.manualReference ?? "—"}`}`
                    : open
                      ? `Link sent · expires ${dt(open.expiresAt)}`
                      : "Not requested yet"}
                </span>
              </li>
            );
          })}
        </ul>
        {docStage && !paid("FINAL") && b.payments.some((p) => p.kind === "FINAL" && p.status === "CREATED") && <ManualPayment kind="FINAL" />}
      </Card>
    );
  }

  function Reminders() {
    return (
      <Card className="flex flex-col gap-3">
        <h2 className="font-semibold">Reminders</h2>
        <dl className="grid grid-cols-2 gap-y-1 text-sm">
          <dt className="text-gray-600">Status</dt>
          <dd className="font-medium">{app.reminderStatus.toLowerCase()}</dd>
          <dt className="text-gray-600">Next</dt>
          <dd>{app.reminderStatus === "ACTIVE" ? dt(app.nextReminderAt) : "—"}</dd>
          <dt className="text-gray-600">Booking follow-ups</dt>
          <dd>{app.paymentFollowups} / 3</dd>
          <dt className="text-gray-600">Document reminders</dt>
          <dd>{app.reminderCount} / 4</dd>
        </dl>
        {(app.stage === "BOOKING_PENDING" || app.stage === "ONBOARDING") && (
          <div className="flex flex-wrap gap-2">
            <ActionForm action={reminderAction} hidden={{ ...hid, op: "SEND" }} submit="Send reminder now" variant="secondary" />
            {app.reminderStatus === "PAUSED" || app.reminderStatus === "ESCALATED" || app.reminderStatus === "STOPPED" ? (
              <ActionForm action={reminderAction} hidden={{ ...hid, op: "RESUME" }} submit="Resume" variant="ghost" />
            ) : (
              <ActionForm action={reminderAction} hidden={{ ...hid, op: "PAUSE" }} submit="Pause" variant="ghost" />
            )}
          </div>
        )}
      </Card>
    );
  }

  function Details() {
    const d = app.details!;
    return (
      <Card className="flex flex-col gap-2 text-sm">
        <h2 className="font-semibold">Company details from client</h2>
        <p><span className="text-gray-600">Activity:</span> {d.activity}</p>
        <p><span className="text-gray-600">Authorised capital:</span> {d.authorisedCapital ? `₹${d.authorisedCapital.toLocaleString("en-IN")}` : "—"}</p>
        <p><span className="text-gray-600">Office:</span> {d.officeAddress}</p>
        <p><span className="text-gray-600">Email:</span> {d.email}</p>
        <p><span className="text-gray-600">Directors:</span> {b.persons.map((p) => p.name).join(", ")}</p>
      </Card>
    );
  }

  function Documents() {
    const groups = new Map<string, typeof b.items>();
    for (const it of b.items) {
      const k = it.personId ? (nameOf.get(it.personId) ?? "Director") : "Company";
      groups.set(k, [...(groups.get(k) ?? []), it]);
    }
    return (
      <Card className="flex flex-col gap-4">
        <h2 className="font-semibold">Documents · {b.items.length - app.docsPending} of {b.items.length} received</h2>
        {[...groups.entries()].map(([who, items]) => (
          <section key={who} className="flex flex-col gap-3">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-500">{who}</h3>
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              {items.map((it) => (
                <div key={it.id} className={cn("flex flex-col gap-2 rounded-xl border p-3", it.status === "REJECTED" ? "border-red-200 bg-danger-soft/40" : "border-gray-200")}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{DOC_INFO[it.type].label}</span>
                    <Badge tone={it.status === "VERIFIED" ? "success" : it.status === "UPLOADED" ? "brand" : it.status === "REJECTED" ? "danger" : "neutral"}>
                      {it.status === "UPLOADED" ? "To review" : it.status.toLowerCase()}
                    </Badge>
                  </div>
                  {it.files.length > 0 && (
                    <div className="flex flex-wrap gap-3">
                      {it.files.map((f) => (
                        <a key={f.id} href={`/api/files/${f.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-semibold text-brand">
                          <Eye size={15} aria-hidden /> {it.files.length > 1 ? `Part ${f.part}` : "View"}
                        </a>
                      ))}
                      <span className="text-xs text-gray-500">v{it.files[0]!.version} · {dt(it.files[0]!.uploadedAt)}</span>
                    </div>
                  )}
                  {it.extracted && (it.extracted.number || it.extracted.name) && (
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-xs">
                      {it.extracted.number && (<><dt className="text-gray-500">Number</dt><dd className="font-mono">{it.extracted.number}</dd></>)}
                      {it.extracted.name && (<><dt className="text-gray-500">Name</dt><dd>{it.extracted.name}</dd></>)}
                      {it.extracted.dob && (<><dt className="text-gray-500">DOB</dt><dd>{it.extracted.dob}</dd></>)}
                      {it.extracted.documentDate && (<><dt className="text-gray-500">Doc date</dt><dd>{it.extracted.documentDate}</dd></>)}
                      <dt className="text-gray-500">Read by</dt><dd>AI ({Math.round((it.extracted.confidence ?? 0) * 100)}% sure) — please check</dd>
                    </dl>
                  )}
                  {it.aiIssues.length > 0 && (
                    <p className="flex items-center gap-1 text-xs text-warning"><AlertTriangle size={14} aria-hidden /> AI flagged: {it.aiIssues.join(", ").replace(/_/g, " ")}</p>
                  )}
                  {it.status === "REJECTED" && <p className="text-xs text-danger">Returned: {it.rejectReason}</p>}
                  {(it.status === "UPLOADED" || it.status === "VERIFIED") && (
                    <div className="flex flex-wrap items-start gap-2">
                      {it.status === "UPLOADED" && <ActionForm action={reviewDocAction} hidden={{ ...hid, itemId: it.id, decision: "VERIFY" }} submit="Verify" variant="success" />}
                      <details className="flex-1">
                        <summary className="cursor-pointer py-2 text-sm font-semibold text-danger">Return to client…</summary>
                        <ActionForm action={reviewDocAction} hidden={{ ...hid, itemId: it.id, decision: "REJECT" }} submit="Return with reason" variant="danger">
                          <Textarea name="reason" aria-label="Reason" placeholder="e.g. Photo is blurry, please retake in daylight" required className="min-h-16" />
                        </ActionForm>
                      </details>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        ))}
      </Card>
    );
  }
}

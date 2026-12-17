import type { Metadata } from "next";
import { and, desc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { CheckCircle2, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { ActionForm } from "@/components/cs/ActionForm";
import { Badge, Card, Input } from "@/components/ui";
import { getDb } from "@/db";
import { auditLogs, crmOutbox, messageLogs, webhookEvents } from "@/db/schema";
import { DOC_REMINDER_OFFSETS_DAYS, MAX_BOOKING_FOLLOWUPS, QUIET_END_HOUR, QUIET_START_HOUR, SEND_HOUR } from "@/domain/reminders";
import { requireStaffPage } from "@/lib/auth";
import { env } from "@/lib/env";
import { maskPhone } from "@/lib/phone";
import { razorpayConfigured } from "@/services/razorpay";
import { TEMPLATES, templateName, type TemplateKey } from "@/services/whatsapp";
import { zohoConfigured, zohoFields, zohoOutboxCounts } from "@/services/zoho";
import { retryZohoAction, testWhatsAppAction, testZohoAction } from "../../actions";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

const when = (d: Date | null | undefined) => (d ? d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "never");
const ago = (d: Date | null | undefined) => {
  if (!d) return "never";
  const min = Math.round((Date.now() - d.getTime()) / 60000);
  return min < 1 ? "just now" : min < 60 ? `${min} min ago` : min < 2880 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} days ago`;
};

function Check({ ok, children, warn }: { ok: boolean; children: ReactNode; warn?: boolean }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      {ok ? <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-success" aria-label="OK" /> : <XCircle size={18} className={`mt-0.5 shrink-0 ${warn ? "text-warning" : "text-danger"}`} aria-label="Not OK" />}
      <span className="min-w-0">{children}</span>
    </li>
  );
}

export default async function SettingsPage() {
  await requireStaffPage("ADMIN");
  const e = env();
  const db = getDb();
  const dayAgo = new Date(Date.now() - 86_400_000);

  const [lastBySource, problems, [lastCron], msgStats, recentMsgs, outbox, stuck] = await Promise.all([
    db
      .select({ source: webhookEvents.source, last: sql<Date>`max(${webhookEvents.createdAt})`.mapWith((v) => new Date(v)), n: sql<number>`count(*)`.mapWith(Number) })
      .from(webhookEvents)
      .groupBy(webhookEvents.source),
    db.select().from(webhookEvents).where(isNotNull(webhookEvents.error)).orderBy(desc(webhookEvents.createdAt)).limit(12),
    db.select().from(auditLogs).where(and(isNull(auditLogs.applicationId), eq(auditLogs.action, "cron.run"))).orderBy(desc(auditLogs.createdAt)).limit(1),
    db
      .select({ status: messageLogs.status, delivery: messageLogs.deliveryStatus, n: sql<number>`count(*)`.mapWith(Number) })
      .from(messageLogs)
      .where(gt(messageLogs.createdAt, dayAgo))
      .groupBy(messageLogs.status, messageLogs.deliveryStatus),
    db.select().from(messageLogs).orderBy(desc(messageLogs.createdAt)).limit(15),
    zohoOutboxCounts(),
    db.select().from(crmOutbox).where(and(isNull(crmOutbox.doneAt), gt(crmOutbox.attempts, 0))).orderBy(desc(crmOutbox.createdAt)).limit(10),
  ]);

  const last = (prefix: string) => {
    const rows = lastBySource.filter((r) => r.source === prefix || r.source.startsWith(`${prefix}.`));
    return rows.reduce<Date | null>((m, r) => (!m || r.last > m ? r.last : m), null);
  };
  const sum = (f: (r: (typeof msgStats)[number]) => boolean) => msgStats.filter(f).reduce((a, r) => a + r.n, 0);
  const sent24 = sum((r) => r.status === "SENT");
  const failed24 = sum((r) => r.status === "FAILED" || r.delivery === "failed");
  const skipped24 = sum((r) => r.status === "SKIPPED");
  const delivered24 = sum((r) => r.delivery === "delivered" || r.delivery === "read");
  const cronAge = lastCron ? Date.now() - lastCron.createdAt.getTime() : Infinity;
  const testMode = e.RAZORPAY_KEY_ID?.startsWith("rzp_test_");

  return (
    <>
      <h1 className="text-2xl font-bold">Settings</h1>
      <p className="text-sm text-gray-600">Connection health and setup checks. Settings themselves live in the server&apos;s <code>.env</code>; change them there and restart.</p>

      <div className="flex flex-wrap items-start gap-5">
        <Card className="flex min-w-0 flex-[1_1_420px] flex-col gap-3">
          <h2 className="font-semibold">Zoho CRM</h2>
          <ul className="flex flex-col gap-2">
            <Check ok={Boolean(e.ZOHO_WEBHOOK_SECRET)}>Webhook secret {e.ZOHO_WEBHOOK_SECRET ? "set" : "not set: Zoho webhooks are refused"}</Check>
            <Check ok={Boolean(last("zoho"))} warn>Last webhook from Zoho: {ago(last("zoho"))}</Check>
            <Check ok={zohoConfigured()} warn>Write-back to deals {zohoConfigured() ? `on (${e.ZOHO_API_URL})` : "off: ZOHO_CLIENT_ID / SECRET / REFRESH_TOKEN not set"}</Check>
            {zohoConfigured() && (
              <Check ok={outbox.gaveUp === 0 && outbox.retrying === 0} warn={outbox.gaveUp === 0}>
                Updates: {outbox.sent24h} sent in 24 h · {outbox.waiting} waiting ({outbox.retrying} retrying) · {outbox.gaveUp} given up
              </Check>
            )}
          </ul>
          <p className="text-xs text-gray-600">
            Deal fields written: {Object.entries(zohoFields()).map(([k, v]) => `${v} (${k})`).join(", ")}
          </p>
          {stuck.length > 0 && (
            <div className="flex flex-col gap-1 rounded-lg bg-warning-soft p-3 text-xs">
              <p className="font-semibold">Updates Zoho refused</p>
              {stuck.map((r) => (
                <p key={r.id} className="break-words">
                  Deal {r.dealId} · {r.attempts} attempt(s) · {r.lastError}
                </p>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-4">
            <ActionForm action={testZohoAction} submit="Test Zoho connection" variant="secondary" className="min-w-0 flex-[1_1_220px]">
              <Input name="dealId" placeholder="Deal id to read (optional)" aria-label="Deal id to read (optional)" />
            </ActionForm>
            {zohoConfigured() && <ActionForm action={retryZohoAction} submit="Retry Zoho updates now" variant="secondary" />}
          </div>
        </Card>

        <Card className="flex min-w-0 flex-[1_1_420px] flex-col gap-3">
          <h2 className="font-semibold">WhatsApp (SmartPing)</h2>
          <ul className="flex flex-col gap-2">
            <Check ok={Boolean(e.SMARTPING_AUTH_KEY)}>Sending {e.SMARTPING_AUTH_KEY ? `on (language ${e.SMARTPING_LANG})` : "off: messages are logged as skipped"}</Check>
            <Check ok={Boolean(e.SMARTPING_WEBHOOK_SECRET)} warn>Delivery reports {e.SMARTPING_WEBHOOK_SECRET ? `expected at ${e.APP_URL}/api/webhooks/whatsapp?secret=…` : "off: SMARTPING_WEBHOOK_SECRET not set"}</Check>
            <Check ok={Boolean(last("whatsapp"))} warn>Last report or reply: {ago(last("whatsapp"))}</Check>
            <Check ok={failed24 === 0} warn={failed24 === 0}>Last 24 h: {sent24} sent · {delivered24} delivered or read · {failed24} failed · {skipped24} skipped</Check>
          </ul>
          <ActionForm action={testWhatsAppAction} submit="Send test message" variant="secondary">
            <Input name="phone" inputMode="numeric" placeholder="Mobile number for the test" aria-label="Mobile number for the test" required />
            <span className="text-xs text-gray-600">Sends the {templateName("loginLink")} template with a link to the login page.</span>
          </ActionForm>
        </Card>

        <Card className="flex min-w-0 flex-[1_1_420px] flex-col gap-3">
          <h2 className="font-semibold">Payments, storage and jobs</h2>
          <ul className="flex flex-col gap-2">
            <Check ok={razorpayConfigured()}>Razorpay {razorpayConfigured() ? (testMode ? "connected in TEST mode" : "connected (live keys)") : "not set: payments use the UPI QR / test page"}</Check>
            <Check ok={Boolean(e.RAZORPAY_WEBHOOK_SECRET)} warn>Razorpay webhook secret {e.RAZORPAY_WEBHOOK_SECRET ? "set" : "not set (the return page and cron still confirm payments)"}; last event {ago(last("razorpay"))}</Check>
            <Check ok={Boolean(e.S3_BUCKET)}>File storage {e.S3_BUCKET ? `${e.S3_ENDPOINT ? `MinIO at ${e.S3_ENDPOINT}` : `AWS S3 (${e.AWS_REGION})`}, bucket ${e.S3_BUCKET}` : "not set: uploads are refused"}</Check>
            <Check ok={Boolean(e.OPENAI_API_KEY)} warn>Document reading {e.OPENAI_API_KEY ? `on (${e.OPENAI_MODEL})` : "off: CS picks the document type by hand"}</Check>
            <Check ok={Boolean(e.CRON_SECRET) && cronAge < 75 * 60_000}>
              Reminder / payment check job: {e.CRON_SECRET ? `last ran ${ago(lastCron?.createdAt)}` : "CRON_SECRET not set"}
              {e.CRON_SECRET && cronAge >= 75 * 60_000 && " — it should run every 30 minutes; check the server's crontab."}
            </Check>
          </ul>
          {lastCron && <pre className="overflow-x-auto rounded-lg bg-gray-50 p-2 text-xs">{JSON.stringify(lastCron.data, null, 1)}</pre>}
        </Card>

        <Card className="flex min-w-0 flex-[1_1_420px] flex-col gap-3">
          <h2 className="font-semibold">Reminders</h2>
          <ul className="flex flex-col gap-1 text-sm text-gray-700">
            <li>Booking payment: {MAX_BOOKING_FOLLOWUPS} follow-ups, one a day, then &quot;call needed&quot;.</li>
            <li>Documents: day {DOC_REMINDER_OFFSETS_DAYS.join(", ")} after the portal unlocks (or after a document is returned), then &quot;call needed&quot;.</li>
            <li>
              Quiet hours: {QUIET_START_HOUR}:00 to {QUIET_END_HOUR}:00 IST; a message due then goes at {SEND_HOUR}:00.
            </li>
            <li>A client who replies STOP gets no automatic reminders; the application is flagged for a call.</li>
          </ul>
          <p className="text-xs text-gray-500">These are fixed in the code (src/domain/reminders.ts).</p>
        </Card>
      </div>

      <Card className="overflow-x-auto p-0">
        <h2 className="px-4 pt-4 font-semibold">WhatsApp templates</h2>
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="text-left text-xs font-bold uppercase tracking-wide text-gray-500">
              {["Template name in SmartPing", "Setting", "Placeholders {{1}}, {{2}}…"].map((h) => <th key={h} className="px-4 py-3">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {(Object.keys(TEMPLATES) as TemplateKey[]).map((k) => (
              <tr key={k} className="border-t border-gray-100">
                <td className="px-4 py-2 font-mono text-xs">{templateName(k)}</td>
                <td className="px-4 py-2 font-mono text-xs text-gray-600">{TEMPLATES[k].envVar}</td>
                <td className="px-4 py-2 text-gray-700">{TEMPLATES[k].params.join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card className="overflow-x-auto p-0">
        <h2 className="px-4 pt-4 font-semibold">Recent WhatsApp messages</h2>
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="text-left text-xs font-bold uppercase tracking-wide text-gray-500">
              {["When", "Template", "To", "Status", "Delivery"].map((h) => <th key={h} className="px-4 py-3">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {recentMsgs.map((m) => (
              <tr key={m.id} className="border-t border-gray-100 align-top">
                <td className="px-4 py-2 text-xs text-gray-600">{when(m.createdAt)}</td>
                <td className="px-4 py-2 font-mono text-xs">{m.template}</td>
                <td className="px-4 py-2 text-xs">{maskPhone(m.phone)}</td>
                <td className="px-4 py-2">
                  <Badge tone={m.status === "SENT" ? "success" : m.status === "FAILED" ? "danger" : "neutral"}>{m.status.toLowerCase()}</Badge>
                  {m.error && <p className="mt-1 max-w-md break-words text-xs text-gray-600">{m.error}</p>}
                </td>
                <td className="px-4 py-2 text-xs">{m.deliveryStatus ?? (m.status === "SENT" ? "no report yet" : "—")}</td>
              </tr>
            ))}
            {!recentMsgs.length && (
              <tr>
                <td className="px-4 py-3 text-gray-500" colSpan={5}>No messages yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      <Card className="overflow-x-auto p-0">
        <h2 className="px-4 pt-4 font-semibold">Recent webhook problems</h2>
        <p className="px-4 text-xs text-gray-600">Webhooks that were refused or failed, newest first. The body shows exactly what the sender posted.</p>
        <table className="w-full min-w-[640px] text-sm">
          <tbody>
            {problems.map((p) => (
              <tr key={p.id} className="border-t border-gray-100 align-top">
                <td className="px-4 py-2 text-xs text-gray-600">{when(p.createdAt)}</td>
                <td className="px-4 py-2 font-mono text-xs">{p.source}</td>
                <td className="px-4 py-2">
                  <p className="text-xs text-danger">{p.error}</p>
                  <details>
                    <summary className="cursor-pointer text-xs font-semibold text-brand">Body</summary>
                    <pre className="max-h-60 max-w-xl overflow-auto rounded bg-gray-50 p-2 text-xs">{JSON.stringify(p.payload, null, 1)}</pre>
                  </details>
                </td>
              </tr>
            ))}
            {!problems.length && (
              <tr>
                <td className="px-4 py-3 text-gray-500">None.</td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
    </>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { and, count, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { PhoneCall } from "lucide-react";
import { Badge, LinkButton, ProgressBar } from "@/components/ui";
import { getDb } from "@/db";
import { applications, clients, staffUsers, type Stage } from "@/db/schema";
import { STAGE_LABEL } from "@/domain/stage";
import { requireStaffPage } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { formatPhone } from "@/lib/phone";

export const metadata: Metadata = { title: "Queue" };
export const dynamic = "force-dynamic";

const TABS: { id: string; label: string; stages?: Stage[]; call?: boolean }[] = [
  { id: "action", label: "Needs action", stages: ["NAME_PENDING", "DOCS_COMPLETE"], call: true },
  { id: "booking", label: "Booking unpaid", stages: ["BOOKING_PENDING"] },
  { id: "name", label: "Name", stages: ["NAME_PENDING", "NAME_APPLIED", "NAME_REJECTED"] },
  { id: "locked", label: "50% unpaid (locked)", stages: ["ADVANCE_PENDING"] },
  { id: "docs", label: "Documents pending", stages: ["ONBOARDING"] },
  { id: "review", label: "Ready for review", stages: ["DOCS_COMPLETE"] },
  { id: "done", label: "Verified / done", stages: ["VERIFIED", "COMPLETED"] },
  { id: "all", label: "All" },
];

function tone(stage: Stage): "neutral" | "brand" | "success" | "warning" | "danger" {
  if (stage === "DOCS_COMPLETE" || stage === "NAME_PENDING") return "brand";
  if (stage === "VERIFIED" || stage === "COMPLETED") return "success";
  if (stage === "NAME_REJECTED" || stage === "CANCELLED") return "danger";
  return "warning";
}

export default async function QueuePage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string; mine?: string }> }) {
  const staff = await requireStaffPage();
  const sp = await searchParams;
  const tab = TABS.find((t) => t.id === sp.tab) ?? TABS[0]!;
  const q = (sp.q ?? "").trim().slice(0, 80);
  const mine = sp.mine === "1";
  const db = getDb();

  const where: SQL[] = [];
  if (tab.stages) {
    const stageCond = inArray(applications.stage, tab.stages);
    where.push(tab.call ? or(stageCond, eq(applications.needsCall, true))! : stageCond);
  }
  if (mine) where.push(eq(applications.assignedCsId, staff.staffId));
  if (q) {
    const like = `%${q.replace(/[%_]/g, "")}%`;
    where.push(
      or(
        ilike(applications.ref, like),
        ilike(clients.name, like),
        ilike(clients.phone, like),
        ilike(applications.approvedName, like),
        sql`array_to_string(${applications.proposedNames}, ' ') ilike ${like}`,
        ilike(applications.zohoDealId, like),
      )!,
    );
  }

  const [rows, byStage, calls] = await Promise.all([
    db
      .select({ app: applications, client: clients, csName: staffUsers.name })
      .from(applications)
      .innerJoin(clients, eq(clients.id, applications.clientId))
      .leftJoin(staffUsers, eq(staffUsers.id, applications.assignedCsId))
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(applications.needsCall), desc(applications.updatedAt))
      .limit(200),
    db.select({ stage: applications.stage, n: count() }).from(applications).groupBy(applications.stage),
    db.select({ n: count() }).from(applications).where(eq(applications.needsCall, true)),
  ]);
  const n = (stages: Stage[]) => byStage.filter((s) => stages.includes(s.stage)).reduce((a, b) => a + b.n, 0);
  const kpis = [
    { label: "Ready for review", value: n(["DOCS_COMPLETE"]), note: "All documents in", cls: "text-brand" },
    { label: "Name to file", value: n(["NAME_PENDING"]), note: "Booking paid", cls: "text-brand" },
    { label: "Portal locked", value: n(["ADVANCE_PENDING"]), note: "Waiting for 50%", cls: "text-warning" },
    { label: "Documents pending", value: n(["ONBOARDING"]), note: "Reminders running", cls: "text-warning" },
    { label: "Call needed", value: calls[0]?.n ?? 0, note: "Reminders didn't work", cls: "text-danger" },
  ];
  const href = (p: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    const merged = { tab: tab.id, q: q || undefined, mine: mine ? "1" : undefined, ...p };
    for (const [k, v] of Object.entries(merged)) if (v) u.set(k, v);
    return `/cs?${u.toString()}`;
  };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Application queue</h1>
          <p className="text-sm text-gray-600">Oldest action first. Rows with a phone icon need a call.</p>
        </div>
        <LinkButton href="/cs/new" size="sm">New application</LinkButton>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-xl border border-gray-200 bg-white p-4">
            <p className="text-xs font-semibold text-gray-600">{k.label}</p>
            <p className={cn("text-2xl font-bold", k.cls)}>{k.value}</p>
            <p className="text-xs text-gray-500">{k.note}</p>
          </div>
        ))}
      </div>

      <form className="flex flex-wrap gap-2" action="/cs">
        <input type="hidden" name="tab" value={tab.id} />
        {mine && <input type="hidden" name="mine" value="1" />}
        <label htmlFor="q" className="sr-only">Search</label>
        <input id="q" name="q" defaultValue={q} placeholder="Search ref, name, phone, company, deal id" className="h-10 min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-3 text-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand-ring" />
        <button type="submit" className="h-10 rounded-lg bg-brand px-4 text-sm font-semibold text-white">Search</button>
        <Link href={href({ mine: mine ? undefined : "1" })} className={cn("flex h-10 items-center rounded-lg border px-3 text-sm font-semibold", mine ? "border-brand bg-brand-soft text-brand" : "border-gray-300 bg-white text-gray-700")}>
          My clients
        </Link>
      </form>

      <nav aria-label="Filters" className="flex gap-2 overflow-x-auto pb-1">
        {TABS.map((t) => (
          <Link key={t.id} href={href({ tab: t.id })} aria-current={t.id === tab.id ? "page" : undefined} className={cn("shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-semibold", t.id === tab.id ? "border-brand bg-brand text-white" : "border-gray-300 bg-white text-gray-700")}>
            {t.label}
          </Link>
        ))}
      </nav>

      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="w-full min-w-[860px] border-collapse text-sm">
          <thead>
            <tr className="text-left text-xs font-bold uppercase tracking-wide text-gray-500">
              {["Company · client", "Stage", "Documents", "Reminders", "CS", "Updated", ""].map((h) => (
                <th key={h} className="px-4 py-3">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-gray-500">Nothing here.</td>
              </tr>
            )}
            {rows.map(({ app, client, csName }) => {
              const total = app.directorsCount * 5 + 1;
              const done = total - app.docsPending;
              return (
                <tr key={app.id} className="border-t border-gray-100 align-middle hover:bg-gray-50">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      {app.needsCall && <PhoneCall size={16} className="shrink-0 text-danger" aria-label="Call needed" />}
                      <div className="flex flex-col">
                        <Link href={`/cs/applications/${app.id}`} className="font-semibold text-gray-900 hover:text-brand">
                          {app.approvedName ?? app.proposedNames[0] ?? "—"}
                        </Link>
                        <span className="text-xs text-gray-600">{client.name} · {formatPhone(client.phone)} · {app.ref}</span>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3"><Badge tone={tone(app.stage)}>{STAGE_LABEL[app.stage]}</Badge></td>
                  <td className="px-4 py-3">
                    {["ONBOARDING", "DOCS_COMPLETE", "VERIFIED", "COMPLETED"].includes(app.stage) ? (
                      <div className="flex w-36 items-center gap-2">
                        <ProgressBar value={(done / total) * 100} tone={done === total ? "success" : "warning"} label="Documents" />
                        <span className="text-xs font-semibold">{done}/{total}</span>
                      </div>
                    ) : (
                      <span className="text-xs text-gray-400">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-gray-600">
                    {app.reminderStatus === "ACTIVE" && app.nextReminderAt
                      ? `Next ${app.nextReminderAt.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}`
                      : app.reminderStatus.toLowerCase()}
                  </td>
                  <td className="px-4 py-3 text-gray-700">{csName ?? <span className="text-gray-400">Unassigned</span>}</td>
                  <td className="px-4 py-3 text-xs text-gray-600">{app.updatedAt.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })}</td>
                  <td className="px-4 py-3">
                    <Link href={`/cs/applications/${app.id}`} className="font-semibold text-brand">Open</Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

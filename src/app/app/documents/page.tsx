import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DocumentCenter, type ChecklistItem } from "@/components/client/DocumentCenter";
import { DOC_INFO } from "@/domain/checklist";
import { canUpload, isPortalUnlocked } from "@/domain/stage";
import { requireClientPage } from "@/lib/auth";
import { loadApplicationBundle } from "@/services/applications";

export const metadata: Metadata = { title: "Documents" };
export const dynamic = "force-dynamic";

export default async function DocumentsPage() {
  const s = await requireClientPage();
  const b = await loadApplicationBundle(s.applicationId);
  if (!isPortalUnlocked(b.app.stage)) redirect("/app");
  if (b.app.stage === "ONBOARDING" && !b.app.detailsDoneAt) redirect("/app/details");

  const personIndexById = new Map(b.persons.map((p) => [p.id, p.index]));
  const order = ["PAN", "AADHAAR", "PHOTO", "SIGNATURE", "ADDRESS_PROOF", "OFFICE_PROOF"];
  const items: ChecklistItem[] = b.items
    .map((i) => ({
      id: i.id,
      type: i.type,
      label: DOC_INFO[i.type].label,
      hint: DOC_INFO[i.type].hint,
      status: i.status,
      personIndex: i.personId ? (personIndexById.get(i.personId) ?? null) : null,
      rejectReason: i.rejectReason,
      issues: i.aiIssues,
      readBack: i.extracted?.number || i.extracted?.name ? [i.extracted?.number, i.extracted?.name].filter(Boolean).join(" · ") : null,
      files: i.files.map((f) => ({ id: f.id, name: f.originalName, part: f.part })),
    }))
    .sort((a, b2) => (a.personIndex ?? 99) - (b2.personIndex ?? 99) || order.indexOf(a.type) - order.indexOf(b2.type));

  return (
    <DocumentCenter
      persons={b.persons.map((p) => ({ index: p.index, name: p.name }))}
      items={items}
      canUpload={canUpload(b.app.stage)}
      stage={b.app.stage}
    />
  );
}

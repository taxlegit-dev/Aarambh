import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageTitle } from "@/components/ui";
import { canUpload } from "@/domain/stage";
import { requireClientPage } from "@/lib/auth";
import { loadApplicationBundle } from "@/services/applications";
import { DetailsForm } from "./DetailsForm";

export const metadata: Metadata = { title: "Company details" };
export const dynamic = "force-dynamic";

export default async function DetailsPage() {
  const s = await requireClientPage();
  const b = await loadApplicationBundle(s.applicationId);
  if (!canUpload(b.app.stage)) redirect("/app");
  return (
    <>
      <PageTitle title="Company details" subtitle="A few details for the incorporation form. Your approved name is already filled in." />
      <DetailsForm
        approvedName={b.app.approvedName ?? ""}
        companyType={b.app.companyType}
        state={b.app.state}
        details={b.app.details ?? {}}
        defaultEmail={b.client.email ?? ""}
        persons={b.persons.map((p) => ({ index: p.index, name: p.name, role: p.role }))}
      />
    </>
  );
}

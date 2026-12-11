import type { Metadata } from "next";
import { Card, PageTitle } from "@/components/ui";
import { requireClientPage } from "@/lib/auth";
import { formatPhone } from "@/lib/phone";
import { getApplicationWithClient } from "@/services/applications";
import { logoutAction } from "../actions";
import { PasswordForm } from "./PasswordForm";

export const metadata: Metadata = { title: "Account" };
export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const s = await requireClientPage();
  const { app, client } = await getApplicationWithClient(s.applicationId);
  return (
    <>
      <PageTitle title="Account" />
      <Card className="flex flex-col gap-1 text-sm">
        <p className="font-semibold">{client.name}</p>
        <p className="text-gray-600">Login ID: {formatPhone(client.phone)}</p>
        <p className="text-gray-600">Application ref: {app.ref}</p>
        <p className="pt-2 text-gray-600">Need help? Reply to any of our WhatsApp messages or call your TaxLegit advisor.</p>
      </Card>
      {client.passwordHash && (
        <Card className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold">Change password</h2>
          <PasswordForm />
        </Card>
      )}
      <form action={logoutAction}>
        <button type="submit" className="h-12 w-full rounded-lg border-2 border-gray-300 bg-white font-semibold text-gray-700 hover:bg-gray-50">
          Sign out
        </button>
      </form>
      <p className="text-xs leading-relaxed text-gray-500">
        Privacy: your documents are stored in a private, encrypted store and used only to register your company. We keep them for as long as the law requires
        for company records and then delete them. Aadhaar numbers are stored masked (last 4 digits only).
      </p>
    </>
  );
}

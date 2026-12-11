import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Card, Logo } from "@/components/ui";
import { getStaffSession } from "@/lib/auth";
import { StaffLoginForm } from "./StaffLoginForm";

export const metadata: Metadata = { title: "Team sign in" };

export default async function StaffLoginPage() {
  if (await getStaffSession()) redirect("/cs");
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-4">
      <Logo />
      <Card className="flex flex-col gap-5 p-6">
        <div>
          <h1 className="text-2xl font-bold">Team sign in</h1>
          <p className="text-sm text-gray-600">For the TaxLegit CS and admin team.</p>
        </div>
        <StaffLoginForm />
      </Card>
    </main>
  );
}

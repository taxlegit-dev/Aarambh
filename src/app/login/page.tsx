import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Card, Logo } from "@/components/ui";
import { getClientSession } from "@/lib/auth";
import { LoginForm } from "./LoginForm";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ expired?: string }> }) {
  if (await getClientSession()) redirect("/app");
  const { expired } = await searchParams;
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-4 py-10">
      <Logo />
      <Card className="flex flex-col gap-5 p-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-bold">Sign in</h1>
          <p className="text-[15px] text-gray-600">Track your company registration, pay and upload documents.</p>
        </div>
        {expired && (
          <p className="rounded-lg bg-warning-soft p-3 text-sm text-gray-900">That link has expired. Sign in below, or ask your advisor for a new link.</p>
        )}
        <LoginForm />
      </Card>
      <p className="text-center text-sm text-gray-600">
        No password yet? Open the link we sent you on WhatsApp. It signs you in directly.
      </p>
    </main>
  );
}

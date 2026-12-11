import Link from "next/link";
import { Lock } from "lucide-react";
import { Logo } from "@/components/ui";
import { requireClientPage } from "@/lib/auth";

export default async function ClientLayout({ children }: { children: React.ReactNode }) {
  await requireClientPage();
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-20 border-b border-gray-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4">
          <Link href="/app" aria-label="Home">
            <Logo />
          </Link>
          <div className="flex items-center gap-4">
            <span className="hidden items-center gap-1 text-xs text-gray-500 sm:flex">
              <Lock size={14} aria-hidden /> Secure
            </span>
            <Link href="/app/account" className="text-sm font-semibold text-brand">
              Account
            </Link>
          </div>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-5 px-4 py-6 pb-28 sm:pb-10">{children}</main>
      <footer className="border-t border-gray-200 bg-white py-4 text-center text-xs text-gray-500">
        TaxLegit Consulting Private Limited · Your documents are stored privately and used only for your company registration.
      </footer>
    </div>
  );
}

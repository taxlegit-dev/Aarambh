import Link from "next/link";
import { LayoutList, LogOut, PlusCircle, Settings, Users } from "lucide-react";
import { requireStaffPage } from "@/lib/auth";
import { staffLogoutAction } from "../actions";

export default async function CsLayout({ children }: { children: React.ReactNode }) {
  const staff = await requireStaffPage();
  const nav = [
    { href: "/cs", label: "Queue", icon: LayoutList },
    { href: "/cs/new", label: "New application", icon: PlusCircle },
    ...(staff.role === "ADMIN"
      ? [
          { href: "/cs/staff", label: "Team", icon: Users },
          { href: "/cs/settings", label: "Settings", icon: Settings },
        ]
      : []),
  ];
  return (
    <div className="flex min-h-dvh flex-wrap">
      <nav aria-label="Main" className="flex w-full flex-col gap-1 bg-[#231a5c] p-3 md:min-h-dvh md:w-60 md:p-4">
        <div className="flex items-center justify-between gap-2 px-2 pb-2 md:pb-6">
          <span className="flex items-center gap-2">
            <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-lg bg-white font-bold text-brand">A</span>
            <span className="font-bold text-white">Aarambh CS</span>
          </span>
        </div>
        <div className="flex gap-1 overflow-x-auto md:flex-col">
          {nav.map((n) => (
            <Link key={n.href} href={n.href} className="flex shrink-0 items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-semibold text-indigo-100 hover:bg-white/10">
              <n.icon size={18} aria-hidden /> {n.label}
            </Link>
          ))}
        </div>
        <div className="mt-2 hidden flex-col gap-2 rounded-lg bg-white/10 p-3 text-xs text-indigo-100 md:mt-auto md:flex">
          <span>
            Signed in as <strong className="text-white">{staff.name}</strong> ({staff.role})
          </span>
          <form action={staffLogoutAction}>
            <button type="submit" className="inline-flex items-center gap-1 font-semibold text-white">
              <LogOut size={14} aria-hidden /> Sign out
            </button>
          </form>
        </div>
      </nav>
      <main className="flex min-w-0 flex-[999_1_560px] flex-col gap-5 p-4 md:p-8">{children}</main>
    </div>
  );
}

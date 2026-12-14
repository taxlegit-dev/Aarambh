import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Clock, XCircle } from "lucide-react";
import { Card, Logo } from "@/components/ui";

const ICON = {
  success: <CheckCircle2 size={28} className="text-success" aria-hidden />,
  pending: <Clock size={28} className="text-brand" aria-hidden />,
  warning: <AlertTriangle size={28} className="text-warning" aria-hidden />,
  error: <XCircle size={28} className="text-danger" aria-hidden />,
};

/** One status screen for the public payment pages (no login needed). */
export function PayStatus({ tone, title, children, footer }: { tone: keyof typeof ICON; title: string; children?: ReactNode; footer?: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-4 py-10">
      <Logo />
      <Card className="flex flex-col gap-4" role={tone === "error" ? "alert" : "status"}>
        <div className="flex items-start gap-3">
          {ICON[tone]}
          <h1 className="text-xl font-bold text-gray-900">{title}</h1>
        </div>
        {children && <div className="flex flex-col gap-3 text-sm text-gray-700">{children}</div>}
        {footer}
      </Card>
      <p className="text-center text-xs text-gray-500">Questions? Reply to our WhatsApp message and your advisor will help.</p>
    </main>
  );
}

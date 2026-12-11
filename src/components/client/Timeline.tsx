import { Check } from "lucide-react";
import { cn } from "@/lib/cn";

export type Step = { title: string; detail?: string; state: "done" | "now" | "next" };

export function Timeline({ steps }: { steps: Step[] }) {
  return (
    <ol className="flex flex-col">
      {steps.map((s, i) => (
        <li key={s.title} className="flex gap-3">
          <div className="flex flex-col items-center">
            <span
              aria-hidden
              className={cn(
                "flex h-6 w-6 shrink-0 items-center justify-center rounded-full",
                s.state === "done" && "bg-success text-white",
                s.state === "now" && "border-[3px] border-brand bg-white",
                s.state === "next" && "border-2 border-gray-300 bg-white",
              )}
            >
              {s.state === "done" && <Check size={14} strokeWidth={3} />}
            </span>
            {i < steps.length - 1 && <span aria-hidden className="w-0.5 flex-1 bg-gray-200" style={{ minHeight: 18 }} />}
          </div>
          <div className="flex flex-col gap-0.5 pb-4">
            <p className={cn("text-sm font-semibold", s.state === "next" ? "text-gray-500" : "text-gray-900")}>
              {s.title}
              <span className="sr-only"> ({s.state === "done" ? "done" : s.state === "now" ? "in progress" : "coming next"})</span>
            </p>
            {s.detail && <p className="text-[13px] text-gray-600">{s.detail}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

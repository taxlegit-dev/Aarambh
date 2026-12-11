import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/cn";

// Small UI kit styled after the existing Aarambh site (brand purple, rounded-lg, gray scale).

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "success";
const BTN: Record<ButtonVariant, string> = {
  primary: "bg-brand text-white hover:bg-brand-dark disabled:bg-gray-300",
  secondary: "bg-white text-brand border-2 border-brand hover:bg-brand-soft disabled:border-gray-300 disabled:text-gray-400",
  ghost: "bg-transparent text-brand hover:bg-brand-soft",
  danger: "bg-white text-danger border-2 border-danger hover:bg-danger-soft",
  success: "bg-success text-white hover:bg-green-800",
};
const SIZE = { md: "h-12 px-5 text-base", sm: "h-10 px-4 text-sm" };

export function buttonClass(variant: ButtonVariant = "primary", size: "md" | "sm" = "md", full = false) {
  return cn(
    "inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-colors disabled:cursor-not-allowed",
    BTN[variant],
    SIZE[size],
    full && "w-full",
  );
}

export function Button({
  variant = "primary",
  size = "md",
  full,
  className,
  ...props
}: ComponentProps<"button"> & { variant?: ButtonVariant; size?: "md" | "sm"; full?: boolean }) {
  return <button type="button" {...props} className={cn(buttonClass(variant, size, full), className)} />;
}

export function LinkButton({
  variant = "primary",
  size = "md",
  full,
  className,
  external,
  ...props
}: ComponentProps<typeof Link> & { variant?: ButtonVariant; size?: "md" | "sm"; full?: boolean; external?: boolean }) {
  const cls = cn(buttonClass(variant, size, full), className);
  if (external) {
    const { href, children, ...rest } = props;
    return (
      <a href={String(href)} target="_blank" rel="noopener noreferrer" className={cls} {...(rest as ComponentProps<"a">)}>
        {children}
      </a>
    );
  }
  return <Link {...props} className={cls} />;
}

export function Card({ className, ...props }: ComponentProps<"div">) {
  return <div {...props} className={cn("rounded-2xl border border-gray-200 bg-white p-5 shadow-sm", className)} />;
}

export function Field({ label, htmlFor, hint, error, children }: { label: string; htmlFor: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-sm font-semibold text-gray-800">
        {label}
      </label>
      {children}
      {hint && !error && <p className="text-xs text-gray-600">{hint}</p>}
      {error && (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

const INPUT = "w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-gray-900 placeholder:text-gray-400 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand-ring disabled:bg-gray-100 disabled:text-gray-600";

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input {...props} className={cn(INPUT, "h-12", className)} />;
}
export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea {...props} className={cn(INPUT, "min-h-24", className)} />;
}
export function Select({ className, ...props }: ComponentProps<"select">) {
  return <select {...props} className={cn(INPUT, "h-12", className)} />;
}

type Tone = "neutral" | "brand" | "success" | "warning" | "danger";
const TONE: Record<Tone, string> = {
  neutral: "bg-gray-100 text-gray-700",
  brand: "bg-brand-soft text-brand",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
};

export function Badge({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={cn("inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-xs font-semibold", TONE[tone], className)}>{children}</span>;
}

const BANNER: Record<Tone, string> = {
  neutral: "border-gray-200 bg-white text-gray-800",
  brand: "border-brand-ring/40 bg-brand-soft text-gray-900",
  success: "border-green-200 bg-success-soft text-gray-900",
  warning: "border-amber-200 bg-warning-soft text-gray-900",
  danger: "border-red-200 bg-danger-soft text-gray-900",
};

export function Banner({ tone = "neutral", title, children, icon, role }: { tone?: Tone; title?: string; children?: ReactNode; icon?: ReactNode; role?: "status" | "alert" }) {
  return (
    <div role={role} className={cn("flex gap-3 rounded-xl border p-4 text-sm leading-relaxed", BANNER[tone])}>
      {icon && <div className="mt-0.5 shrink-0">{icon}</div>}
      <div className="flex min-w-0 flex-col gap-1">
        {title && <p className="font-semibold">{title}</p>}
        {children}
      </div>
    </div>
  );
}

export function ProgressBar({ value, tone = "brand", label }: { value: number; tone?: "brand" | "success" | "warning"; label: string }) {
  const color = tone === "success" ? "bg-success" : tone === "warning" ? "bg-amber-500" : "bg-brand";
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100} className="h-2 w-full overflow-hidden rounded-full bg-gray-200">
      <div className={cn("h-full rounded-full transition-all", color)} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function PageTitle({ title, subtitle }: { title: string; subtitle?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h1 className="text-2xl font-bold leading-tight text-gray-900">{title}</h1>
      {subtitle && <p className="text-[15px] leading-relaxed text-gray-600">{subtitle}</p>}
    </div>
  );
}

export function Logo({ compact }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-base font-bold text-white">
        A
      </span>
      <span className="text-lg font-bold text-gray-900">Aarambh</span>
      {!compact && <span className="text-xs text-gray-500">by TaxLegit</span>}
    </span>
  );
}

"use client";

import { useActionState, type ReactNode } from "react";
import { Button } from "@/components/ui";
import type { ActionState } from "@/lib/action";
import { cn } from "@/lib/cn";

/** A small form bound to a CS server action, with inline success/error feedback. */
export function ActionForm({
  action,
  hidden,
  submit,
  variant = "primary",
  children,
  confirm,
  className,
  size = "sm",
  full,
}: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  hidden?: Record<string, string>;
  submit: string;
  variant?: "primary" | "secondary" | "danger" | "success" | "ghost";
  children?: ReactNode;
  confirm?: string;
  className?: string;
  size?: "sm" | "md";
  full?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form
      action={formAction}
      className={cn("flex flex-col gap-2", className)}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {hidden && Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      <Button type="submit" variant={variant} size={size} full={full} disabled={pending}>
        {pending ? "Working…" : submit}
      </Button>
      {state?.error && <p role="alert" className="whitespace-pre-line text-sm text-danger">{state.error}</p>}
      {state?.ok && state.message && <p role="status" className="whitespace-pre-line text-sm text-success">{state.message}</p>}
    </form>
  );
}

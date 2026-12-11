"use client";

import { useActionState } from "react";
import { Banner, Button, Field, Input } from "@/components/ui";
import { changePasswordAction } from "../actions";

export function PasswordForm() {
  const [state, action, pending] = useActionState(changePasswordAction, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      {state?.error && <Banner tone="danger" role="alert">{state.error}</Banner>}
      {state?.ok && <Banner tone="success" role="status">{state.message}</Banner>}
      <Field label="Current password" htmlFor="current">
        <Input id="current" name="current" type="password" autoComplete="current-password" required />
      </Field>
      <Field label="New password" htmlFor="next" hint="At least 8 characters">
        <Input id="next" name="next" type="password" autoComplete="new-password" minLength={8} required />
      </Field>
      <Field label="Repeat new password" htmlFor="confirm">
        <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required />
      </Field>
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? "Saving…" : "Change password"}
      </Button>
    </form>
  );
}

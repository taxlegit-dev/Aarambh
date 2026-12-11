"use client";

import { useActionState } from "react";
import { Banner, Button, Field, Input } from "@/components/ui";
import { staffLogin } from "./actions";

export function StaffLoginForm() {
  const [state, action, pending] = useActionState(staffLogin, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      {state?.error && <Banner tone="danger" role="alert">{state.error}</Banner>}
      <Field label="Work email" htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="username" required />
      </Field>
      <Field label="Password" htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <Button type="submit" full disabled={pending}>{pending ? "Signing in…" : "Sign in"}</Button>
    </form>
  );
}

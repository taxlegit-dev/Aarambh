"use client";

import { useActionState } from "react";
import { Banner, Button, Field, Input } from "@/components/ui";
import { clientLogin } from "./actions";

export function LoginForm() {
  const [state, action, pending] = useActionState(clientLogin, null);
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      {state?.error && <Banner tone="danger" role="alert">{state.error}</Banner>}
      <Field label="Mobile number" htmlFor="phone" hint="The number you gave our team">
        <Input id="phone" name="phone" type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="98765 43210" required maxLength={14} />
      </Field>
      <Field label="Password" htmlFor="password" hint="Sent to you on WhatsApp after your name was approved">
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <Button type="submit" full disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}

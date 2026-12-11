"use client";

import { useActionState } from "react";
import { Banner, Button, Field, Input } from "@/components/ui";
import { submitNamesAction } from "@/app/app/actions";

export function NewNamesForm() {
  const [state, action, pending] = useActionState(submitNamesAction, null);
  if (state?.ok) return <Banner tone="success" role="status" title="Names received">{state.message}</Banner>;
  return (
    <form action={action} className="flex flex-col gap-4">
      {state?.error && <Banner tone="danger" role="alert">{state.error}</Banner>}
      {[1, 2, 3].map((n) => (
        <Field key={n} label={n === 1 ? "First choice" : n === 2 ? "Second choice" : "Third choice (optional)"} htmlFor={`name${n}`}>
          <Input id={`name${n}`} name={`name${n}`} required={n === 1} placeholder={n === 1 ? "e.g. Sharma Kitchen Foods Private Limited" : ""} maxLength={150} />
        </Field>
      ))}
      <Button type="submit" full disabled={pending}>
        {pending ? "Sending…" : "Send new names"}
      </Button>
    </form>
  );
}

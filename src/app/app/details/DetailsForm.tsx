"use client";

import { useActionState } from "react";
import { Lock } from "lucide-react";
import { Banner, Button, Card, Field, Input, Textarea } from "@/components/ui";
import type { ApplicationDetails } from "@/db/schema";
import { saveDetailsAction } from "../actions";

export function DetailsForm(props: {
  approvedName: string;
  companyType: string;
  state: string;
  details: ApplicationDetails;
  defaultEmail: string;
  persons: { index: number; name: string; role: string }[];
}) {
  const [state, action, pending] = useActionState(saveDetailsAction, null);
  const d = props.details;
  return (
    <form action={action} className="flex flex-col gap-5">
      {state?.error && <Banner tone="danger" role="alert">{state.error}</Banner>}
      <Card className="flex flex-col gap-4">
        <Field label="Company name" htmlFor="approved" hint="Approved by MCA · can't be changed here">
          <div id="approved" className="flex h-12 items-center justify-between rounded-lg border border-gray-200 bg-gray-100 px-3 font-semibold text-gray-900">
            <span className="truncate">{props.approvedName}</span>
            <Lock size={16} className="shrink-0 text-gray-500" aria-hidden />
          </div>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Company type" htmlFor="ctype">
            <Input id="ctype" value={props.companyType} disabled readOnly />
          </Field>
          <Field label="State" htmlFor="state">
            <Input id="state" value={props.state} disabled readOnly />
          </Field>
        </div>
        <Field label="What will the company do?" htmlFor="activity" hint="One or two sentences, e.g. manufacturing and wholesale of packaged snacks">
          <Textarea id="activity" name="activity" defaultValue={d.activity ?? ""} required maxLength={500} />
        </Field>
        <Field label="Authorised capital (₹)" htmlFor="authorisedCapital" hint="Most new companies choose ₹1,00,000">
          <Input id="authorisedCapital" name="authorisedCapital" type="number" inputMode="numeric" min={1000} step={1000} defaultValue={d.authorisedCapital ?? 100000} required />
        </Field>
        <Field label="Registered office address" htmlFor="officeAddress" hint="Full address with PIN code, as on the electricity bill">
          <Textarea id="officeAddress" name="officeAddress" defaultValue={d.officeAddress ?? ""} required maxLength={500} />
        </Field>
        <Field label="Email for MCA filings" htmlFor="email">
          <Input id="email" name="email" type="email" autoComplete="email" defaultValue={d.email ?? props.defaultEmail} required />
        </Field>
      </Card>

      <Card className="flex flex-col gap-4">
        <div>
          <h2 className="text-base font-semibold">Directors</h2>
          <p className="text-sm text-gray-600">Full names as on PAN. You&apos;ll upload documents for each of them next.</p>
        </div>
        {props.persons.map((p) => (
          <Field key={p.index} label={p.index === 0 ? "Director 1 (you)" : `Director ${p.index + 1}`} htmlFor={`person_${p.index}`}>
            <Input id={`person_${p.index}`} name={`person_${p.index}`} defaultValue={p.name.startsWith("Director ") ? "" : p.name} required maxLength={120} />
          </Field>
        ))}
      </Card>

      <div className="fixed inset-x-0 bottom-0 z-10 border-t border-gray-200 bg-white p-4 sm:static sm:border-0 sm:bg-transparent sm:p-0">
        <div className="mx-auto max-w-3xl">
          <Button type="submit" full disabled={pending}>
            {pending ? "Saving…" : "Save and continue to documents"}
          </Button>
        </div>
      </div>
    </form>
  );
}

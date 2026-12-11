"use client";

import { useActionState, useState } from "react";
import { Banner, Button, Field, Input, Select, Textarea } from "@/components/ui";
import { createApplicationAction } from "../../actions";

const STATES = [
  "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Delhi", "Goa", "Gujarat", "Haryana", "Himachal Pradesh",
  "Jammu and Kashmir", "Jharkhand", "Karnataka", "Kerala", "Ladakh", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram",
  "Nagaland", "Odisha", "Puducherry", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh",
  "Uttarakhand", "West Bengal", "Andaman and Nicobar Islands", "Chandigarh", "Dadra and Nagar Haveli and Daman and Diu", "Lakshadweep",
];

const fmt = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");

export function NewApplicationForm({ bookingAmount }: { bookingAmount: number }) {
  const [state, action, pending] = useActionState(createApplicationAction, null);
  const [total, setTotal] = useState(0);
  const advance = total / 2;
  const balance = total - bookingAmount - advance;

  return (
    <form action={action} className="flex flex-col gap-5">
      {state?.error && <Banner tone="danger" role="alert">{state.error}</Banner>}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Client name" htmlFor="clientName">
          <Input id="clientName" name="clientName" required maxLength={120} />
        </Field>
        <Field label="WhatsApp mobile" htmlFor="phone" hint="10 digits; also their login ID">
          <Input id="phone" name="phone" type="tel" inputMode="numeric" required maxLength={14} />
        </Field>
        <Field label="Email (optional)" htmlFor="email">
          <Input id="email" name="email" type="email" />
        </Field>
        <Field label="Zoho deal ID (optional)" htmlFor="zohoDealId">
          <Input id="zohoDealId" name="zohoDealId" maxLength={64} />
        </Field>
        <Field label="Company type" htmlFor="companyType">
          <Select id="companyType" name="companyType" defaultValue="Private Limited">
            {["Private Limited", "One Person Company", "LLP", "Section 8 Company", "Public Limited"].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </Select>
        </Field>
        <Field label="State" htmlFor="state">
          <Select id="state" name="state" defaultValue="Uttar Pradesh">
            {STATES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        </Field>
        <Field label="Number of directors / partners" htmlFor="directorsCount" hint="The applicant uploads documents for all of them">
          <Input id="directorsCount" name="directorsCount" type="number" min={1} max={15} defaultValue={2} required />
        </Field>
        <Field label="Total fee (₹)" htmlFor="totalFeeRupees">
          <Input id="totalFeeRupees" name="totalFeeRupees" type="number" min={bookingAmount * 2} step={1} required onChange={(e) => setTotal(Number(e.target.value) || 0)} />
        </Field>
      </div>
      {total > 0 && (
        <p className={balance < 0 ? "rounded-lg bg-danger-soft p-3 text-sm" : "rounded-lg bg-brand-soft p-3 text-sm"}>
          {balance < 0
            ? `The total must be at least ${fmt(bookingAmount * 2)}.`
            : `Booking ${fmt(bookingAmount)} → 50% ${fmt(advance)} (unlocks the portal) → balance ${fmt(balance)}.`}
        </p>
      )}
      <Field label="Proposed company names" htmlFor="proposedNames" hint="One per line, in order of preference (up to 6)">
        <Textarea id="proposedNames" name="proposedNames" required placeholder={"Sharma Foods Private Limited\nSharma Agro Foods Private Limited"} />
      </Field>
      <Button type="submit" disabled={pending}>{pending ? "Creating…" : "Create and send booking link"}</Button>
    </form>
  );
}

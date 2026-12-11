import type { Metadata } from "next";
import { Card } from "@/components/ui";
import { requireStaffPage } from "@/lib/auth";
import { env } from "@/lib/env";
import { NewApplicationForm } from "./NewApplicationForm";

export const metadata: Metadata = { title: "New application" };

export default async function NewApplicationPage() {
  await requireStaffPage();
  return (
    <>
      <div>
        <h1 className="text-2xl font-bold">New application</h1>
        <p className="text-sm text-gray-600">
          Use this until Zoho is connected (Zoho deals will then create applications automatically). Saving sends the client the ₹{env().BOOKING_AMOUNT.toLocaleString("en-IN")} booking link on WhatsApp.
        </p>
      </div>
      <Card className="max-w-3xl">
        <NewApplicationForm bookingAmount={env().BOOKING_AMOUNT} />
      </Card>
    </>
  );
}

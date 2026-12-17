import { NextResponse } from "next/server";
import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { bearer } from "@/lib/http";
import { audit, SYSTEM } from "@/services/audit";
import { reconcileOpenPayments } from "@/services/payments";
import { runReminders } from "@/services/reminders";
import { flushZohoOutbox } from "@/services/zoho";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const step = <T,>(name: string, p: Promise<T>) =>
  p.catch((e) => {
    console.error(`[cron] ${name} failed`, e instanceof Error ? e.message : e);
    return null;
  });

// Payment check + reminders + Zoho retries. Called every 30 minutes by the server's crontab with:
// Authorization: Bearer <CRON_SECRET>
export async function GET(req: Request) {
  const secret = env().CRON_SECRET;
  const got = bearer(req);
  if (!secret || !got || !safeEqual(secret, got)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const started = Date.now();
  // First catch payments whose webhook was missed, so nobody who paid gets a payment reminder.
  const payments = await step("reconcile", reconcileOpenPayments());
  const reminders = await step("reminders", runReminders());
  const zoho = await step("zoho", flushZohoOutbox({ limit: 200 }));
  const summary = { payments, reminders, zoho, ms: Date.now() - started };
  // Recorded so Settings can show when the job last ran (an alert sign if it stops).
  await audit(null, SYSTEM, "cron.run", summary).catch(() => undefined);
  return NextResponse.json({ ok: true, payments, ...(reminders ?? {}), zoho });
}

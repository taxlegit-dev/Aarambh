import { NextResponse } from "next/server";
import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { bearer } from "@/lib/http";
import { reconcileOpenPayments } from "@/services/payments";
import { runReminders } from "@/services/reminders";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Payment check + reminders. Called every 30 minutes by the server's crontab with: Authorization: Bearer <CRON_SECRET>
export async function GET(req: Request) {
  const secret = env().CRON_SECRET;
  const got = bearer(req);
  if (!secret || !got || !safeEqual(secret, got)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // First catch payments whose webhook was missed, so nobody who paid gets a payment reminder.
  const payments = await reconcileOpenPayments().catch((e) => {
    console.error("[cron] reconcile failed", e instanceof Error ? e.message : e);
    return null;
  });
  const summary = await runReminders();
  return NextResponse.json({ ok: true, payments, ...summary });
}

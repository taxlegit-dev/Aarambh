import { NextResponse } from "next/server";
import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { bearer } from "@/lib/http";
import { runReminders } from "@/services/reminders";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Called every 30 minutes by the server's crontab with: Authorization: Bearer <CRON_SECRET>
export async function GET(req: Request) {
  const secret = env().CRON_SECRET;
  const got = bearer(req);
  if (!secret || !got || !safeEqual(secret, got)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const summary = await runReminders();
  return NextResponse.json({ ok: true, ...summary });
}

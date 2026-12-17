import { NextResponse } from "next/server";
import { sha256, safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { parseWhatsAppEvents } from "@/domain/whatsapp-events";
import { claimEvent, finishEvent } from "@/services/webhooks";
import { applyWhatsAppEvents } from "@/services/whatsapp-inbound";

export const dynamic = "force-dynamic";

const MAX_BODY = 1_000_000;

// SmartPing → delivery reports (sent / delivered / read / failed) and client replies.
// Set the callback URL in SmartPing to <APP_URL>/api/webhooks/whatsapp?secret=<SMARTPING_WEBHOOK_SECRET>
// (or send the secret in an X-Webhook-Secret header if the account allows headers).
// A reply of STOP pauses automatic reminders and asks CS to call; START opts back in.
function authorised(req: Request): boolean {
  const secret = env().SMARTPING_WEBHOOK_SECRET;
  const got = req.headers.get("x-webhook-secret") ?? new URL(req.url).searchParams.get("secret");
  return Boolean(secret && got && safeEqual(secret, got));
}

// Meta-style verification handshake, for accounts whose callback setup asks for it.
export async function GET(req: Request) {
  const u = new URL(req.url).searchParams;
  const secret = env().SMARTPING_WEBHOOK_SECRET;
  const token = u.get("hub.verify_token");
  if (u.get("hub.mode") === "subscribe" && secret && token && safeEqual(secret, token)) return new Response(u.get("hub.challenge") ?? "", { status: 200 });
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

export async function POST(req: Request) {
  if (!authorised(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return NextResponse.json({ error: "Too large" }, { status: 413 });
  const raw = await req.text();
  if (raw.length > MAX_BODY) return NextResponse.json({ error: "Too large" }, { status: 413 });

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    // Some accounts post form data; keep the fields as a flat object.
    body = Object.fromEntries(new URLSearchParams(raw));
  }

  // The raw body is kept even when nothing in it is recognised, so the format can be checked later.
  const claim = await claimEvent("whatsapp", `sha256:${sha256(raw)}`, body);
  if (!claim.fresh) return NextResponse.json({ ok: true, duplicate: true });
  try {
    const events = parseWhatsAppEvents(body);
    const summary = await applyWhatsAppEvents(events);
    const recognised = events.statuses.length + events.inbound.length;
    await finishEvent(claim.id, recognised ? undefined : "No delivery report or reply recognised in this payload", false);
    return NextResponse.json({ ok: true, ...summary });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await finishEvent(claim.id, msg);
    console.error("[whatsapp webhook]", msg);
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { consumeAccessLink, startClientSession } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";

// Links in WhatsApp messages: /l/<token> signs the client in and opens their portal.
export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  if (!rateLimit(`magic:${ip}`, 30, 15 * 60_000).ok || !/^[A-Za-z0-9_-]{20,64}$/.test(token)) {
    return NextResponse.redirect(new URL("/login?expired=1", req.url));
  }
  const session = await consumeAccessLink(token);
  if (!session) return NextResponse.redirect(new URL("/login?expired=1", req.url));
  await startClientSession(session.clientId, session.applicationId);
  return NextResponse.redirect(new URL("/app", req.url));
}

import { NextResponse, type NextRequest } from "next/server";
import { CLIENT_COOKIE, STAFF_COOKIE, verifySession } from "@/lib/session-token";

// First line of defence: checks the session signature (not just its contents).
// Every page, action and API route checks access again on the server.
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (pathname.startsWith("/app")) {
    const s = await verifySession(req.cookies.get(CLIENT_COOKIE)?.value);
    if (s?.typ !== "client") return NextResponse.redirect(new URL("/login", req.url));
  }

  if ((pathname.startsWith("/cs") && pathname !== "/cs/login") || pathname.startsWith("/api/cs")) {
    const s = await verifySession(req.cookies.get(STAFF_COOKIE)?.value);
    if (s?.typ !== "staff") {
      if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Sign in again", code: "UNAUTHENTICATED" }, { status: 401 });
      return NextResponse.redirect(new URL("/cs/login", req.url));
    }
  }
  return NextResponse.next();
}

export const config = { matcher: ["/app/:path*", "/cs/:path*", "/api/cs/:path*"] };

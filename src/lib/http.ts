import "server-only";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { env } from "./env";
import { AppError, toPublicError } from "./errors";

/** Wraps a route handler: readable errors for the user, logged details for us. */
export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (err) {
      if (err instanceof ZodError) {
        return NextResponse.json({ error: err.issues[0]?.message ?? "Please check the form", code: "INVALID" }, { status: 400 });
      }
      const { status, body } = toPublicError(err);
      return NextResponse.json(body, { status });
    }
  };
}

/** Cookie-authenticated POSTs must come from our own pages (CSRF protection). */
export function assertSameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  const allowed = new URL(env().APP_URL).origin;
  const self = new URL(req.url).origin;
  if (!origin || (origin !== allowed && origin !== self)) throw new AppError("Request blocked", 403, "BAD_ORIGIN");
}

export function bearer(req: Request): string | null {
  const h = req.headers.get("authorization");
  return h?.startsWith("Bearer ") ? h.slice(7) : null;
}

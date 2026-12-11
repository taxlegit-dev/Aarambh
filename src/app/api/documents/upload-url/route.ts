import { NextResponse } from "next/server";
import { getClientSession } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import { assertSameOrigin, handle } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { requestUpload, uploadRequestSchema } from "@/services/documents";

export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  const s = await getClientSession();
  if (!s) throw new AppError("Please sign in again.", 401, "UNAUTHENTICATED");
  if (!rateLimit(`upload:${s.applicationId}`, 120, 60 * 60_000).ok) throw new AppError("Too many uploads. Please wait a little.", 429, "RATE_LIMITED");
  const input = uploadRequestSchema.parse(await req.json());
  return NextResponse.json(await requestUpload(s.applicationId, input));
});

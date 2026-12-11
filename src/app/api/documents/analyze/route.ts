import { NextResponse } from "next/server";
import { z } from "zod";
import { getClientSession } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import { assertSameOrigin, handle } from "@/lib/http";
import { analyzeUpload } from "@/services/documents";

export const maxDuration = 60;

export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  const s = await getClientSession();
  if (!s) throw new AppError("Please sign in again.", 401, "UNAUTHENTICATED");
  const { uploadId } = z.object({ uploadId: z.string().min(1).max(64) }).parse(await req.json());
  const a = await analyzeUpload(s.applicationId, uploadId);
  // Only what the screen needs; the full reading stays on the server.
  return NextResponse.json({ uploadId: a.uploadId, docType: a.docType, source: a.source, issues: a.issues });
});

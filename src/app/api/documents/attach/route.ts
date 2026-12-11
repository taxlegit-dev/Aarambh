import { NextResponse } from "next/server";
import { getClientSession } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import { assertSameOrigin, handle } from "@/lib/http";
import { attachSchema, attachUploads } from "@/services/documents";

export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  const s = await getClientSession();
  if (!s) throw new AppError("Please sign in again.", 401, "UNAUTHENTICATED");
  const input = attachSchema.parse(await req.json());
  return NextResponse.json(await attachUploads(s.applicationId, input, { type: "CLIENT", id: s.clientId }));
});

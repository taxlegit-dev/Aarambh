import { NextResponse } from "next/server";
import { getClientSession, getStaffSession } from "@/lib/auth";
import { forbidden } from "@/lib/errors";
import { handle } from "@/lib/http";
import { audit } from "@/services/audit";
import { getFileForViewer } from "@/services/documents";
import { presignView } from "@/services/s3";

// Opens a private file through a 5-minute link, after checking who is asking.
export const GET = handle(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const { file, applicationId } = await getFileForViewer(id);
  const staff = await getStaffSession();
  const client = staff ? null : await getClientSession();
  if (!staff && client?.applicationId !== applicationId) throw forbidden();
  if (staff) await audit(applicationId, { type: "STAFF", id: staff.staffId }, "file.viewed", { fileId: id });
  const url = await presignView(file.s3Key, file.originalName);
  return NextResponse.redirect(url, { headers: { "Cache-Control": "no-store" } });
});

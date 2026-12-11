import { PassThrough, Readable } from "node:stream";
import { ZipArchive } from "archiver";
import { DOC_INFO } from "@/domain/checklist";
import { getStaffSession } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import { handle } from "@/lib/http";
import { loadApplicationBundle } from "@/services/applications";
import { audit } from "@/services/audit";
import { getObjectStream } from "@/services/s3";

export const runtime = "nodejs";
export const maxDuration = 300;

const safe = (s: string) => s.replace(/[^A-Za-z0-9 ._-]/g, "").trim().replace(/\s+/g, "_") || "file";

// Streams all current documents of one application as a ZIP (one folder per director).
export const GET = handle(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const staff = await getStaffSession();
  if (!staff) throw new AppError("Sign in again", 401, "UNAUTHENTICATED");
  const { id } = await params;
  const b = await loadApplicationBundle(id);
  const nameOf = new Map(b.persons.map((p) => [p.id, `${p.index + 1}_${safe(p.name)}`]));

  const archive = new ZipArchive({ zlib: { level: 6 } });
  const out = new PassThrough();
  archive.on("error", (e: Error) => out.destroy(e));
  archive.pipe(out);

  void (async () => {
    for (const item of b.items) {
      const folder = item.personId ? nameOf.get(item.personId)! : "Company";
      for (const f of item.files) {
        const ext = f.originalName.includes(".") ? f.originalName.split(".").pop() : f.mime.split("/")[1];
        const fname = `${folder}/${safe(DOC_INFO[item.type].label)}${item.files.length > 1 ? `_part${f.part}` : ""}.${ext}`;
        archive.append(await getObjectStream(f.s3Key) as NodeJS.ReadableStream & Readable, { name: fname });
      }
    }
    await archive.finalize();
  })().catch((e) => out.destroy(e));

  await audit(id, { type: "STAFF", id: staff.staffId }, "documents.zip_downloaded");
  const filename = `${b.app.ref}_${safe(b.app.approvedName ?? b.client.name)}.zip`;
  return new Response(Readable.toWeb(out) as ReadableStream, {
    headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" },
  });
});

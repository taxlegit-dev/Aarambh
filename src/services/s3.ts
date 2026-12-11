import "server-only";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";

let client: S3Client | null = null;

function s3(): { client: S3Client; bucket: string } {
  const e = env();
  if (!e.S3_BUCKET || !e.AWS_ACCESS_KEY_ID || !e.AWS_SECRET_ACCESS_KEY) {
    throw new AppError("File storage is not configured yet.", 503, "STORAGE_NOT_CONFIGURED");
  }
  client ??= new S3Client({
    region: e.AWS_REGION,
    credentials: { accessKeyId: e.AWS_ACCESS_KEY_ID, secretAccessKey: e.AWS_SECRET_ACCESS_KEY },
  });
  return { client, bucket: e.S3_BUCKET };
}

/** Browser uploads straight to S3; the server fixes the key, type and maximum size. */
export async function presignUpload(key: string, contentType: string, maxBytes: number) {
  const { client, bucket } = s3();
  return createPresignedPost(client, {
    Bucket: bucket,
    Key: key,
    Conditions: [
      ["content-length-range", 1, maxBytes],
      ["eq", "$Content-Type", contentType],
    ],
    Fields: { "Content-Type": contentType },
    Expires: 300,
  });
}

/** Short-lived link for viewing a private file. */
export async function presignView(key: string, downloadName?: string): Promise<string> {
  const { client, bucket } = s3();
  return getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ...(downloadName ? { ResponseContentDisposition: `inline; filename="${downloadName.replace(/"/g, "")}"` } : {}),
    }),
    { expiresIn: 300 },
  );
}

export async function getObject(key: string): Promise<{ bytes: Uint8Array; contentType: string | undefined; size: number }> {
  const { client, bucket } = s3();
  const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!out.Body) throw new AppError("File not found in storage", 404, "NOT_FOUND");
  const bytes = await out.Body.transformToByteArray();
  return { bytes, contentType: out.ContentType, size: bytes.byteLength };
}

export async function getObjectStream(key: string): Promise<NodeJS.ReadableStream> {
  const { client, bucket } = s3();
  const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!out.Body) throw new AppError("File not found in storage", 404, "NOT_FOUND");
  return out.Body as NodeJS.ReadableStream;
}

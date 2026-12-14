import "server-only";
import { GetObjectCommand, S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";

let client: S3Client | null = null;

/**
 * One client for AWS S3 (production) and MinIO (local). Switching is settings only:
 *  - MinIO: S3_ENDPOINT + access keys (path-style URLs, as MinIO expects)
 *  - AWS:   no S3_ENDPOINT; access keys optional: without them the SDK uses the server's IAM role
 */
export function storageClientConfig(e = env()): S3ClientConfig {
  const custom = Boolean(e.S3_ENDPOINT);
  return {
    region: e.AWS_REGION,
    ...(custom
      ? {
          endpoint: e.S3_ENDPOINT,
          forcePathStyle: true,
          // Only send checksums S3 requires; some S3-compatible stores reject the SDK's newer defaults.
          requestChecksumCalculation: "WHEN_REQUIRED" as const,
          responseChecksumValidation: "WHEN_REQUIRED" as const,
        }
      : {}),
    ...(e.AWS_ACCESS_KEY_ID && e.AWS_SECRET_ACCESS_KEY
      ? { credentials: { accessKeyId: e.AWS_ACCESS_KEY_ID, secretAccessKey: e.AWS_SECRET_ACCESS_KEY } }
      : {}),
  };
}

function s3(): { client: S3Client; bucket: string } {
  const e = env();
  if (!e.S3_BUCKET) throw new AppError("File storage is not configured yet.", 503, "STORAGE_NOT_CONFIGURED");
  client ??= new S3Client(storageClientConfig(e));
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

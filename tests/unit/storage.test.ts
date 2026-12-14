import { describe, expect, it } from "vitest";
import type { Env } from "@/lib/env";
import { storageClientConfig } from "@/services/s3";

const base = { AWS_REGION: "ap-south-1", S3_BUCKET: "docs" } as Env;

describe("storage: MinIO locally, AWS S3 in production, settings only", () => {
  it("MinIO: custom endpoint, path-style URLs, static keys", () => {
    const c = storageClientConfig({ ...base, S3_ENDPOINT: "http://localhost:9000", AWS_ACCESS_KEY_ID: "k", AWS_SECRET_ACCESS_KEY: "s" });
    expect(c).toMatchObject({ endpoint: "http://localhost:9000", forcePathStyle: true, requestChecksumCalculation: "WHEN_REQUIRED" });
    expect(c.credentials).toEqual({ accessKeyId: "k", secretAccessKey: "s" });
  });

  it("AWS: no endpoint override, and no keys means the server's IAM role is used", () => {
    const c = storageClientConfig({ ...base, S3_ENDPOINT: "" });
    expect(c).toEqual({ region: "ap-south-1" });
  });
});

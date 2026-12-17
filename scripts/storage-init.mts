// Creates the private document bucket in local MinIO. Usage: npm run storage:init
// Production (AWS S3) buckets are created and configured in AWS, never by this script.
import "./load-env.mts";
import { CreateBucketCommand, HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";

const { S3_ENDPOINT, S3_BUCKET, AWS_REGION = "ap-south-1", AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY } = process.env;
if (!S3_ENDPOINT || !S3_BUCKET || !AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY) {
  console.error("Set S3_ENDPOINT, S3_BUCKET, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY (MinIO only).");
  process.exit(1);
}
const s3 = new S3Client({
  region: AWS_REGION,
  endpoint: S3_ENDPOINT,
  forcePathStyle: true,
  credentials: { accessKeyId: AWS_ACCESS_KEY_ID, secretAccessKey: AWS_SECRET_ACCESS_KEY },
});
try {
  await s3.send(new HeadBucketCommand({ Bucket: S3_BUCKET }));
  console.log(`Bucket "${S3_BUCKET}" already exists.`);
} catch {
  await s3.send(new CreateBucketCommand({ Bucket: S3_BUCKET })); // private by default
  console.log(`Bucket "${S3_BUCKET}" created (private).`);
}

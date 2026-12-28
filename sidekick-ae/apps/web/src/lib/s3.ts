import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

let client: S3Client | undefined;

function s3(): S3Client {
  client ??= new S3Client({
    region: process.env.S3_REGION ?? "us-east-1",
    endpoint: process.env.S3_ENDPOINT || undefined,
    forcePathStyle: !!process.env.S3_ENDPOINT, // MinIO
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
    },
  });
  return client;
}

export function uploadBucket(): string {
  const bucket = process.env.S3_BUCKET;
  if (!bucket) throw new Error("S3_BUCKET is not set");
  return bucket;
}

/** Presigned PUT bound to an exact content type and byte length. */
export function presignUpload(args: { bucket: string; key: string; contentType: string; sizeBytes: number; expiresInSeconds: number }) {
  return getSignedUrl(
    s3(),
    new PutObjectCommand({ Bucket: args.bucket, Key: args.key, ContentType: args.contentType, ContentLength: args.sizeBytes }),
    { expiresIn: args.expiresInSeconds }
  );
}

export function presignDownload(args: { bucket: string; key: string; filename: string; expiresInSeconds: number }) {
  return getSignedUrl(
    s3(),
    new GetObjectCommand({
      Bucket: args.bucket,
      Key: args.key,
      ResponseContentDisposition: `attachment; filename="${args.filename.replace(/["\\\r\n]/g, "_")}"`,
    }),
    { expiresIn: args.expiresInSeconds }
  );
}

/** Size of the stored object, or null if it does not exist. */
export async function objectSize(bucket: string, key: string): Promise<number | null> {
  try {
    const head = await s3().send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return head.ContentLength ?? null;
  } catch (err) {
    const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status === 404) return null;
    throw err;
  }
}

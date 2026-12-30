import "server-only";
import { DeleteObjectCommand, GetBucketCorsCommand, GetObjectCommand, PutBucketCorsCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

// Works with any S3-compatible storage. Set S3_* for Backblaze B2 (or anything else);
// the older R2_* variables still work as a fallback.
//   Backblaze B2: S3_ENDPOINT=https://s3.<region>.backblazeb2.com  S3_REGION=<region>  e.g. us-east-005
//   Cloudflare R2: S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com  S3_REGION=auto
const env = (k: string) => process.env[k] || undefined;

export const STORAGE = {
  endpoint: env("S3_ENDPOINT") ?? (env("R2_ACCOUNT_ID") ? `https://${env("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com` : undefined),
  region: env("S3_REGION") ?? "auto",
  accessKeyId: env("S3_ACCESS_KEY_ID") ?? env("R2_ACCESS_KEY_ID") ?? "",
  secretAccessKey: env("S3_SECRET_ACCESS_KEY") ?? env("R2_SECRET_ACCESS_KEY") ?? "",
  bucket: env("S3_BUCKET") ?? env("R2_BUCKET") ?? "bmgtorah-media",
};

// Oracle Object Storage overflow (Dec 30, 2026): B2 free tier is ~9.5/10GB,
// so NEW uploads go to the Always Free OCI bucket (20GB) when OCI_S3_* is set.
// Keys for Oracle objects are prefixed "oci/" in the DB (media_key/file_key);
// that prefix is the storage-backend marker - no schema change needed.
// Playback routes by prefix in mediaUrl() (media2.bmgtorah.us via Cloudflare
// Cloud Connector). Existing unprefixed keys stay on B2 untouched.
// If OCI_S3_* is unset, everything falls back to the legacy single backend.
// If an Oracle upload fails, it errors to the uploader - we deliberately do
// NOT silently fall back to B2, which is nearly full.
export const OCI_STORAGE = {
  endpoint: env("OCI_S3_ENDPOINT"),
  region: env("OCI_S3_REGION") ?? "us-chicago-1",
  accessKeyId: env("OCI_S3_ACCESS_KEY_ID") ?? "",
  secretAccessKey: env("OCI_S3_SECRET_ACCESS_KEY") ?? "",
  bucket: env("OCI_S3_BUCKET") ?? "bmgtorah-media-overflow",
};
export const OCI_ENABLED = Boolean(OCI_STORAGE.endpoint && OCI_STORAGE.accessKeyId && OCI_STORAGE.secretAccessKey);
export const isOciKey = (key: string) => key.startsWith("oci/");

type Backend = { client: S3Client; bucket: string };
const clients = new Map<string, Backend>();

function backendFor(key?: string): Backend {
  const oci = key ? isOciKey(key) : OCI_ENABLED;
  const name = oci ? "oci" : "b2";
  let b = clients.get(name);
  if (!b) {
    const cfg = oci ? OCI_STORAGE : STORAGE;
    b = {
      bucket: cfg.bucket,
      client: new S3Client({
        region: cfg.region,
        endpoint: cfg.endpoint,
        credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
        forcePathStyle: oci, // OCI S3-compat endpoint is path-style
        // Presigned browser uploads must not require checksum headers the browser won't send
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
      }),
    };
    clients.set(name, b);
  }
  return b;
}

function s3() {
  return backendFor().client;
}

const ALLOWED = /^(audio\/(mpeg|mp4|x-m4a|aac|ogg|wav|x-wav|webm)|video\/(mp4|webm|quicktime)|application\/pdf|image\/(jpeg|png|webp))$/;
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB

export function isAllowedType(contentType: string) {
  return ALLOWED.test(contentType);
}

/** Builds a tidy object key: shiurim/2026/11/<random>-<cleaned-name>.mp3 */
export function makeKey(folder: "shiurim" | "sources" | "images", filename: string) {
  const now = new Date();
  const clean = filename.toLowerCase().replace(/[^a-z0-9.\-]+/g, "-").replace(/-+/g, "-").slice(-80);
  const rand = crypto.randomUUID().slice(0, 8);
  const key = `${folder}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${rand}-${clean}`;
  return OCI_ENABLED ? `oci/${key}` : key;
}

/** A short-lived URL the browser can PUT the file to directly (the file never touches our server). */
export async function presignUpload(key: string, contentType: string) {
  const b = backendFor(key);
  const cmd = new PutObjectCommand({ Bucket: b.bucket, Key: key, ContentType: contentType });
  return getSignedUrl(b.client, cmd, { expiresIn: 60 * 60 });
}

export async function deleteObject(key: string) {
  const b = backendFor(key);
  await b.client.send(new DeleteObjectCommand({ Bucket: b.bucket, Key: key }));
}

/**
 * Short-lived download/stream URL for a file in a private bucket.
 * Served through /api/media/<key>, so the bucket never has to be public.
 */
export async function presignDownload(key: string, opts: { download?: boolean; expiresIn?: number } = {}) {
  const filename = key.split("/").pop() ?? "file";
  const b = backendFor(key);
  const cmd = new GetObjectCommand({
    Bucket: b.bucket,
    Key: key,
    ...(opts.download ? { ResponseContentDisposition: `attachment; filename="${filename.replace(/"/g, "")}"` } : {}),
  });
  return getSignedUrl(b.client, cmd, { expiresIn: opts.expiresIn ?? 6 * 60 * 60 });
}

/** Lets browsers on these origins PUT files straight into the bucket (needed for uploads). */
export async function setUploadCors(origins: string[]) {
  await s3().send(new PutBucketCorsCommand({
    Bucket: STORAGE.bucket,
    CORSConfiguration: {
      CORSRules: [{
        AllowedOrigins: origins,
        AllowedMethods: ["GET", "HEAD", "PUT"],
        AllowedHeaders: ["*"],
        ExposeHeaders: ["ETag"],
        MaxAgeSeconds: 3600,
      }],
    },
  }));
}

export async function getCors() {
  try {
    const r = await s3().send(new GetBucketCorsCommand({ Bucket: STORAGE.bucket }));
    return r.CORSRules ?? [];
  } catch (e) {
    return { error: (e as Error).name + ": " + (e as Error).message };
  }
}

/** Server-side upload (used by importers that copy files from elsewhere). */
export async function putObject(key: string, body: Uint8Array, contentType: string) {
  const b = backendFor(key);
  await b.client.send(new PutObjectCommand({ Bucket: b.bucket, Key: key, Body: body, ContentType: contentType }));
}

/** Reads a whole stored object (used by the re-shrink tool). */
export async function getObjectBytes(key: string): Promise<Uint8Array> {
  const b = backendFor(key);
  const r = await b.client.send(new GetObjectCommand({ Bucket: b.bucket, Key: key }));
  return new Uint8Array(await r.Body!.transformToByteArray());
}

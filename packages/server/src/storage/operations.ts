import { resolveR2Bucket } from "../bindings/cf-bindings.ts";
import type { RinEnv } from "../env.ts";
import { AppError } from "../infra/errors.ts";
import type { StoredStorageConfig } from "../infra/settings-store.ts";
import { readResponseBytesLimited } from "../infra/utils.ts";
import { buildPublicBlobUrl, buildSafeR2MediaHttpMetadata } from "./headers.ts";
import { fetchS3Object, signAndFetchS3 } from "./s3-signing.ts";

export { readResponseBytesLimited };

const MAX_STORAGE_READ_BYTES = 10 * 1024 * 1024;
export const MAX_S3_UPLOAD_BYTES = 50 * 1024 * 1024;

function hasS3Config(cfg: StoredStorageConfig | null | undefined): cfg is StoredStorageConfig {
  return Boolean(cfg?.s3Endpoint && cfg?.s3Bucket && cfg?.s3AccessKeyId && cfg?.s3SecretAccessKey);
}

export async function putStorageObjectStream(
  env: RinEnv,
  s3Cfg: StoredStorageConfig | null | undefined,
  key: string,
  body: ReadableStream<Uint8Array> | Uint8Array,
  contentType: string,
  cacheControl?: string,
): Promise<{ url: string; backend: "r2" | "s3" }> {
  const r2 = resolveR2Bucket(env);
  if (r2) {
    await r2.bucket.put(key, body as ReadableStream<Uint8Array> | Uint8Array, {
      httpMetadata: buildSafeR2MediaHttpMetadata(contentType, cacheControl),
    });
    return { url: buildPublicBlobUrl(s3Cfg, key), backend: "r2" };
  }
  if (!hasS3Config(s3Cfg)) {
    throw new AppError("BAD_REQUEST", 400, "media.storageNotConfigured");
  }
  let bytes: Uint8Array;
  if (body instanceof Uint8Array) {
    if (body.byteLength > MAX_S3_UPLOAD_BYTES) {
      throw AppError.raw(
        "BAD_REQUEST",
        413,
        `Upload exceeds maximum size (${MAX_S3_UPLOAD_BYTES} bytes)`,
      );
    }
    bytes = body;
  } else {
    const read = await readResponseBytesLimited(new Response(body), MAX_S3_UPLOAD_BYTES);
    if (!read) {
      throw AppError.raw(
        "BAD_REQUEST",
        413,
        `Upload exceeds maximum size (${MAX_S3_UPLOAD_BYTES} bytes)`,
      );
    }
    bytes = read;
  }
  const uploaded = await signAndFetchS3(s3Cfg, "PUT", key, bytes, contentType);
  return { url: uploaded.publicUrl, backend: "s3" };
}

export async function headStorageObject(
  env: RinEnv,
  s3Cfg: StoredStorageConfig | null | undefined,
  key: string,
  backend?: "r2" | "s3",
): Promise<{ sizeBytes: number; contentType: string | null } | null> {
  if (!backend || backend === "r2") {
    const r2 = resolveR2Bucket(env);
    if (r2) {
      const head = await r2.bucket.head(key);
      if (!head) return null;
      let contentType = head.httpMetadata?.contentType ?? null;
      if (!contentType && typeof head.writeHttpMetadata === "function") {
        const headers = new Headers();
        head.writeHttpMetadata(headers);
        contentType = headers.get("content-type");
      }
      return {
        sizeBytes: typeof head.size === "number" ? head.size : 0,
        contentType,
      };
    }
  }
  if ((!backend || backend === "s3") && hasS3Config(s3Cfg)) {
    const res = await fetchS3Object(s3Cfg, key, "HEAD");
    if (!res) return null;
    const len = Number.parseInt(res.headers.get("content-length") ?? "", 10);
    const contentType = res.headers.get("content-type");
    await res.body?.cancel().catch(() => {});
    return {
      sizeBytes: Number.isFinite(len) && len >= 0 ? len : 0,
      contentType,
    };
  }
  return null;
}

function normalizeContentTypeBase(contentType: string | null | undefined): string {
  return (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

/**
 * Write a content-addressed object only if it does not already exist with matching size and type.
 * Performs a Class B HEAD check before attempting a Class A PUT on R2 or S3.
 */
export async function putStorageObjectIfAbsent(
  env: RinEnv,
  s3Cfg: StoredStorageConfig | null | undefined,
  key: string,
  bytes: Uint8Array,
  contentType: string,
  cacheControl?: string,
): Promise<{ url: string; backend: "r2" | "s3"; skipped: boolean }> {
  const r2 = resolveR2Bucket(env);
  const backend: "r2" | "s3" | undefined = r2 ? "r2" : hasS3Config(s3Cfg) ? "s3" : undefined;
  if (!backend) {
    throw new AppError("BAD_REQUEST", 400, "media.storageNotConfigured");
  }

  const expectedType = normalizeContentTypeBase(contentType);
  const existing = await headStorageObject(env, s3Cfg, key, backend).catch(() => null);
  const existingType = normalizeContentTypeBase(existing?.contentType);
  const matchesExisting =
    existing !== null &&
    existing.sizeBytes === bytes.byteLength &&
    (!existingType || !expectedType || existingType === expectedType);

  if (matchesExisting) {
    return { url: buildPublicBlobUrl(s3Cfg, key), backend, skipped: true };
  }

  if (backend === "r2" && r2) {
    await r2.bucket.put(key, bytes, {
      httpMetadata: buildSafeR2MediaHttpMetadata(contentType, cacheControl),
      ...(existing === null ? { onlyIf: { etagDoesNotMatch: "*" } } : {}),
    });
    return { url: buildPublicBlobUrl(s3Cfg, key), backend: "r2", skipped: false };
  }

  const uploaded = await signAndFetchS3(
    s3Cfg as StoredStorageConfig,
    "PUT",
    key,
    bytes,
    contentType,
  );
  return { url: uploaded.publicUrl, backend: "s3", skipped: false };
}

export async function putStorageObject(
  env: RinEnv,
  s3Cfg: StoredStorageConfig | null | undefined,
  key: string,
  bytes: Uint8Array,
  contentType: string,
  cacheControl?: string,
): Promise<{ url: string; backend: "r2" | "s3" }> {
  const r2 = resolveR2Bucket(env);
  if (r2) {
    await r2.bucket.put(key, bytes, {
      httpMetadata: buildSafeR2MediaHttpMetadata(contentType, cacheControl),
    });
    return { url: buildPublicBlobUrl(s3Cfg, key), backend: "r2" };
  }
  if (!hasS3Config(s3Cfg)) {
    throw new AppError("BAD_REQUEST", 400, "media.storageNotConfigured");
  }
  const uploaded = await signAndFetchS3(s3Cfg, "PUT", key, bytes, contentType);
  return { url: uploaded.publicUrl, backend: "s3" };
}

export async function deleteStorageObject(
  env: RinEnv,
  s3Cfg: StoredStorageConfig | null | undefined,
  key: string,
  backend?: string,
): Promise<void> {
  if (!backend || backend === "r2") {
    const r2 = resolveR2Bucket(env);
    if (r2) {
      await r2.bucket.delete(key).catch(() => {});
      return;
    }
  }
  if ((!backend || backend === "s3") && hasS3Config(s3Cfg)) {
    await signAndFetchS3(s3Cfg, "DELETE", key).catch(() => {});
  }
}

export async function getStorageObject(
  env: RinEnv,
  s3Cfg: StoredStorageConfig | null | undefined,
  key: string,
  preferredBackend?: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const r2 = resolveR2Bucket(env);
  if (r2 && preferredBackend !== "s3") {
    const obj = await r2.bucket.get(key);
    if (obj) {
      return {
        bytes: new Uint8Array(await obj.arrayBuffer()),
        contentType: obj.httpMetadata?.contentType ?? "application/octet-stream",
      };
    }
  }
  if (hasS3Config(s3Cfg)) {
    const s3Res = await fetchS3Object(s3Cfg, key, "GET").catch(() => null);
    if (s3Res) {
      const bytes = await readResponseBytesLimited(s3Res, MAX_STORAGE_READ_BYTES);
      if (bytes) {
        return {
          bytes,
          contentType:
            s3Res.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream",
        };
      }
    }
  }
  return null;
}

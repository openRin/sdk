import { Buffer } from "node:buffer";
import { isMissingTableError, SETTING_KEYS } from "@openrin/core";
import { sanitizeSvg } from "@openrin/markdown/edge";
import { resolveR2Bucket } from "../bindings/cf-bindings.ts";
import type { ServerEnv } from "../env.ts";
import { Router } from "../host/router.ts";
import { AppError } from "../infra/errors.ts";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "../infra/settings-store.ts";
import { safeJsonParse } from "../infra/utils.ts";
import { sniffImageMimeFromBytes } from "../media/image-mime.ts";
import { requireAnyPermission } from "../middleware/auth.ts";
import { setCacheScope } from "../middleware/cache-scope.ts";
import { putStorageObjectIfAbsent } from "../storage/operations.ts";

const MAX_EXTERNAL_ASSET_BYTES = 2 * 1024 * 1024;
const MAX_D1_ASSET_BYTES = 512 * 1024;
const ALLOWED_RASTER_EXTS = new Set(["png", "jpg", "webp", "gif", "ico", "avif"]);

const CREATE_SITE_ASSETS_SQL = `CREATE TABLE IF NOT EXISTS site_assets (
  key TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  data_base64 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
)`;

const UPSERT_SITE_ASSET_SQL =
  "INSERT INTO site_assets (key, content_type, data_base64, size_bytes, created_at) " +
  "VALUES (?, ?, ?, ?, ?) " +
  "ON CONFLICT(key) DO UPDATE SET " +
  "content_type = excluded.content_type, " +
  "data_base64 = excluded.data_base64, " +
  "size_bytes = excluded.size_bytes, " +
  "created_at = excluded.created_at";

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

function hasS3Config(cfg: StoredStorageConfig | null | undefined): cfg is StoredStorageConfig {
  return Boolean(cfg?.s3Endpoint && cfg?.s3Bucket && cfg?.s3AccessKeyId && cfg?.s3SecretAccessKey);
}

function toOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}

async function readS3Config(db: D1Database): Promise<StoredStorageConfig | null> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.STORAGE_S3)
      .first<{ value_json?: string }>();
    if (!row?.value_json) return null;
    return safeJsonParse<StoredStorageConfig>(row.value_json, DEFAULT_STORAGE_S3);
  } catch (err) {
    if (!isMissingTableError(err)) {
      console.error("[admin-assets] failed to read S3 config:", err);
    }
    return null;
  }
}

async function validateAndNormalizeAsset(
  file: File,
  rawBytes: Uint8Array,
): Promise<{ bytes: Uint8Array; contentType: string; ext: string }> {
  if (rawBytes.byteLength === 0) {
    throw AppError.raw("VALIDATION_ERROR", 400, "Uploaded file is empty");
  }

  const sniffed = sniffImageMimeFromBytes(rawBytes);
  if (sniffed && ALLOWED_RASTER_EXTS.has(sniffed.ext)) {
    return { bytes: rawBytes, contentType: sniffed.mimeType, ext: sniffed.ext };
  }

  const declaredMime = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  const isSvgCandidate =
    declaredMime === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg");
  if (isSvgCandidate) {
    const rawSvg = textDecoder.decode(rawBytes);
    const sanitized = sanitizeSvg(rawSvg);
    if (!/^<svg(?:\s|>|\/)/i.test(sanitized)) {
      throw AppError.raw("VALIDATION_ERROR", 400, "Invalid SVG image");
    }
    return {
      bytes: textEncoder.encode(sanitized),
      contentType: "image/svg+xml",
      ext: "svg",
    };
  }

  throw AppError.raw(
    "VALIDATION_ERROR",
    400,
    "Unsupported image format (allowed: png, webp, jpeg, gif, ico, avif, svg)",
  );
}

export function createAdminAssetsRoutes(): Router<ServerEnv> {
  const app = new Router<ServerEnv>();

  app.post("/upload", requireAnyPermission(["site:manage", "media:upload"]), async (c) => {
    let formData: FormData;
    try {
      formData = await c.req.raw.formData();
    } catch {
      throw AppError.raw("VALIDATION_ERROR", 400, "Expected multipart/form-data payload");
    }

    const rawEntry = formData.get("file");
    if (!(rawEntry instanceof File)) {
      throw AppError.raw("VALIDATION_ERROR", 400, 'Missing "file" upload field');
    }

    const rawDb = c.get("rawDb");
    const r2 = resolveR2Bucket(c.env);
    const s3Cfg = await readS3Config(rawDb);
    const hasExternalStorage = Boolean(r2 || hasS3Config(s3Cfg));
    const maxBytes = hasExternalStorage ? MAX_EXTERNAL_ASSET_BYTES : MAX_D1_ASSET_BYTES;

    const rawBytes = new Uint8Array(await rawEntry.arrayBuffer());
    if (rawBytes.byteLength > maxBytes) {
      throw AppError.raw(
        "BAD_REQUEST",
        413,
        `Asset exceeds maximum size limit (${Math.round(maxBytes / 1024)} KB)`,
      );
    }

    const { bytes, contentType, ext } = await validateAndNormalizeAsset(rawEntry, rawBytes);
    if (bytes.byteLength > maxBytes) {
      throw AppError.raw(
        "BAD_REQUEST",
        413,
        `Asset exceeds maximum size limit (${Math.round(maxBytes / 1024)} KB)`,
      );
    }

    const digest = await crypto.subtle.digest("SHA-256", toOwnedArrayBuffer(bytes));
    const hash = Buffer.from(digest).toString("hex").slice(0, 16);
    const key = `_site/${hash}.${ext}`;

    let url: string;
    if (hasExternalStorage) {
      const uploaded = await putStorageObjectIfAbsent(c.env, s3Cfg, key, bytes, contentType);
      url = uploaded.url;
    } else {
      const runUpsert = async () => {
        const nowIso = new Date().toISOString();
        const dataBase64 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
          "base64",
        );
        await rawDb
          .prepare(UPSERT_SITE_ASSET_SQL)
          .bind(key, contentType, dataBase64, bytes.byteLength, nowIso)
          .run();
      };
      try {
        const existing = await rawDb
          .prepare("SELECT content_type, size_bytes FROM site_assets WHERE key = ? LIMIT 1")
          .bind(key)
          .first<{ content_type: string; size_bytes: number }>();
        if (
          !existing ||
          existing.size_bytes !== bytes.byteLength ||
          existing.content_type !== contentType
        ) {
          await runUpsert();
        }
      } catch (err) {
        if (!isMissingTableError(err)) throw err;
        await rawDb.prepare(CREATE_SITE_ASSETS_SQL).run();
        await runUpsert();
      }
      url = `/blob/${key}`;
    }

    setCacheScope(c, "none");
    return c.json({ url });
  });

  return app;
}

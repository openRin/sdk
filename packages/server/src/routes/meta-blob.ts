import { Buffer } from "node:buffer";
import {
  buildR2CacheControl,
  normalizeR2CacheConfig,
  type SiteFaviconVariants,
} from "@openrin/contracts";
import { getReadSession, normalizeSiteFaviconVariants, SETTING_KEYS } from "@openrin/core";
import { resolveR2Bucket } from "../bindings/cf-bindings.ts";
import type { ServerEnv } from "../env.ts";
import { getIsolateCache, invalidateIsolateCache } from "../infra/isolate-cache.ts";
import type { StoredStorageConfig } from "../infra/settings-store.ts";
import { safeJsonParse } from "../infra/utils.ts";
import {
  isGenericBinaryMime,
  sniffBlobBodyMime,
  sniffImageMimeFromBytes,
} from "../media/image-mime.ts";
import { buildSafeBlobHeaders, DEFAULT_MEDIA_CACHE_CONTROL } from "../storage/headers.ts";
import { fetchS3Object } from "../storage/s3-signing.ts";

const META_SETTING_TTL_MS = 30_000;
export const FAVICON_CACHE_CONTROL = "public, max-age=3600, stale-while-revalidate=86400";

export function invalidateMetaSettingCaches(d1?: D1Database): void {
  if (d1) {
    delete getIsolateCache(d1).metaSettings;
    return;
  }
  invalidateIsolateCache();
}

async function readCachedS3Config(d1: D1Database): Promise<StoredStorageConfig | null> {
  const now = Date.now();
  const bucket = getIsolateCache(d1);
  const entry = bucket.metaSettings;
  if (entry?.s3 && entry.s3.expiresAt > now) {
    return entry.s3.value;
  }
  try {
    const row = await getReadSession(d1)
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.STORAGE_S3)
      .first<{ value_json?: string }>();
    const value = row?.value_json
      ? safeJsonParse<StoredStorageConfig | null>(row.value_json, null)
      : null;
    bucket.metaSettings = { ...entry, s3: { value, expiresAt: now + META_SETTING_TTL_MS } };
    return value;
  } catch {
    return null;
  }
}

export async function readCachedFaviconAndOptionalS3(
  d1: D1Database,
  needS3: boolean,
): Promise<{
  favicon: string;
  variants: SiteFaviconVariants;
  s3?: StoredStorageConfig | null;
}> {
  const now = Date.now();
  const bucket = getIsolateCache(d1);
  const entry = bucket.metaSettings;
  const favFresh = entry?.favicon && entry.favicon.expiresAt > now;
  const s3Fresh = !needS3 || (entry?.s3 && entry.s3.expiresAt > now);
  if (favFresh && s3Fresh) {
    return {
      favicon: entry!.favicon!.value,
      variants: entry!.favicon!.variants,
      s3: entry?.s3?.value,
    };
  }

  try {
    const keys = needS3
      ? [SETTING_KEYS.SITE_FAVICON, SETTING_KEYS.SITE_FAVICON_VARIANTS, SETTING_KEYS.STORAGE_S3]
      : [SETTING_KEYS.SITE_FAVICON, SETTING_KEYS.SITE_FAVICON_VARIANTS];
    const res = await getReadSession(d1)
      .prepare(
        `SELECT key, value_json FROM site_settings WHERE key IN (${keys.map(() => "?").join(", ")})`,
      )
      .bind(...keys)
      .all<{ key: string; value_json: string }>();
    const map = new Map((res.results ?? []).map((r) => [r.key, r.value_json]));
    const rawFav = map.get(SETTING_KEYS.SITE_FAVICON);
    const parsedFav = rawFav ? safeJsonParse<unknown>(rawFav, "") : "";
    const favicon = typeof parsedFav === "string" ? parsedFav.trim() : "";
    const rawVariants = map.get(SETTING_KEYS.SITE_FAVICON_VARIANTS);
    const variants =
      favicon && rawVariants
        ? normalizeSiteFaviconVariants(safeJsonParse<unknown>(rawVariants, {}))
        : {};

    const nextEntry = {
      ...entry,
      favicon: { value: favicon, variants, expiresAt: now + META_SETTING_TTL_MS },
      ...(needS3
        ? {
            s3: {
              value: map.get(SETTING_KEYS.STORAGE_S3)
                ? safeJsonParse<StoredStorageConfig | null>(map.get(SETTING_KEYS.STORAGE_S3), null)
                : null,
              expiresAt: now + META_SETTING_TTL_MS,
            },
          }
        : {}),
    };
    bucket.metaSettings = nextEntry;
    return { favicon, variants, s3: nextEntry.s3?.value };
  } catch {
    return { favicon: "", variants: {}, s3: null };
  }
}

export async function readCachedSiteFavicon(d1: D1Database): Promise<string> {
  const { favicon } = await readCachedFaviconAndOptionalS3(d1, false);
  return favicon;
}

export async function readCachedSiteFaviconBundle(
  d1: D1Database,
): Promise<{ favicon: string; variants: SiteFaviconVariants }> {
  const { favicon, variants } = await readCachedFaviconAndOptionalS3(d1, false);
  return { favicon, variants };
}

export async function readCachedMediaAndOptionalS3(
  d1: D1Database,
  needS3: boolean,
): Promise<{
  mediaCacheControl: string;
  s3?: StoredStorageConfig | null;
}> {
  const now = Date.now();
  const bucket = getIsolateCache(d1);
  const entry = bucket.metaSettings;
  const mediaFresh = entry?.mediaCacheControl && entry.mediaCacheControl.expiresAt > now;
  const s3Fresh = !needS3 || (entry?.s3 && entry.s3.expiresAt > now);
  if (mediaFresh && s3Fresh) {
    return {
      mediaCacheControl: entry!.mediaCacheControl!.value,
      s3: entry?.s3?.value,
    };
  }

  try {
    const keys: string[] = [];
    if (!mediaFresh) keys.push(SETTING_KEYS.R2_CACHE_CONFIG);
    if (needS3 && !s3Fresh) keys.push(SETTING_KEYS.STORAGE_S3);
    const res = await getReadSession(d1)
      .prepare(
        `SELECT key, value_json FROM site_settings WHERE key IN (${keys.map(() => "?").join(", ")})`,
      )
      .bind(...keys)
      .all<{ key: string; value_json: string }>();
    const map = new Map((res.results ?? []).map((r) => [r.key, r.value_json]));

    const mediaCacheControl = mediaFresh
      ? entry!.mediaCacheControl!.value
      : buildR2CacheControl(
          normalizeR2CacheConfig(
            map.get(SETTING_KEYS.R2_CACHE_CONFIG)
              ? safeJsonParse<unknown>(map.get(SETTING_KEYS.R2_CACHE_CONFIG), null)
              : null,
          ).media,
          DEFAULT_MEDIA_CACHE_CONTROL,
        );
    const nextEntry = {
      ...entry,
      ...(!mediaFresh
        ? { mediaCacheControl: { value: mediaCacheControl, expiresAt: now + META_SETTING_TTL_MS } }
        : {}),
      ...(needS3 && !s3Fresh
        ? {
            s3: {
              value: map.get(SETTING_KEYS.STORAGE_S3)
                ? safeJsonParse<StoredStorageConfig | null>(map.get(SETTING_KEYS.STORAGE_S3), null)
                : null,
              expiresAt: now + META_SETTING_TTL_MS,
            },
          }
        : {}),
    };
    bucket.metaSettings = nextEntry;
    return { mediaCacheControl, s3: nextEntry.s3?.value };
  } catch {
    return {
      mediaCacheControl: mediaFresh ? entry!.mediaCacheControl!.value : DEFAULT_MEDIA_CACHE_CONTROL,
      s3: s3Fresh ? entry?.s3?.value : null,
    };
  }
}

export async function readCachedMediaCacheControl(d1: D1Database): Promise<string> {
  const { mediaCacheControl } = await readCachedMediaAndOptionalS3(d1, false);
  return mediaCacheControl;
}

export function decodeBlobKey(rawPath: string): string | null {
  const raw = rawPath.replace(/^\/blob\//, "");
  if (!raw) return null;
  try {
    const decoded = raw
      .split("/")
      .filter((seg) => seg.length > 0)
      .map((seg) => decodeURIComponent(seg));
    if (decoded.length === 0 || decoded.some((seg) => seg === "." || seg === "..")) {
      return null;
    }
    return decoded.join("/");
  } catch {
    return null;
  }
}

async function serveSiteAssetFromD1(
  key: string,
  method: "GET" | "HEAD",
  env: ServerEnv["Bindings"],
  applyHeaders: (sourceHeaders: Headers) => Headers,
  ifNoneMatch?: string | null,
): Promise<Response | null> {
  if (!key.startsWith("_site/") || !env?.DB) {
    return null;
  }
  let row: { content_type: string; data_base64?: string; size_bytes: number } | null = null;
  try {
    const sql =
      method === "HEAD"
        ? "SELECT content_type, size_bytes FROM site_assets WHERE key = ? LIMIT 1"
        : "SELECT content_type, data_base64, size_bytes FROM site_assets WHERE key = ? LIMIT 1";
    row = await getReadSession(env.DB)
      .prepare(sql)
      .bind(key)
      .first<{ content_type: string; data_base64?: string; size_bytes: number }>();
  } catch {
    return null;
  }
  if (!row) {
    return null;
  }

  const etag = `"${key}-${row.size_bytes}"`;
  const sourceHeaders = new Headers({
    "Content-Type": row.content_type,
    ETag: etag,
    "Cache-Control": DEFAULT_MEDIA_CACHE_CONTROL,
    "Content-Length": String(row.size_bytes),
  });
  if (ifNoneMatch && ifNoneMatch.trim() === etag) {
    return new Response(null, { status: 304, headers: applyHeaders(sourceHeaders) });
  }
  if (method === "HEAD") {
    return new Response(null, { status: 200, headers: applyHeaders(sourceHeaders) });
  }

  const decoded = Buffer.from(row.data_base64 ?? "", "base64");
  const bytes = new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
  sourceHeaders.set("Content-Length", String(bytes.byteLength));
  return new Response(bytes, { status: 200, headers: applyHeaders(sourceHeaders) });
}

export async function serveBlobKey(
  key: string,
  method: "GET" | "HEAD",
  env: ServerEnv["Bindings"],
  cacheControl?: string,
  preloadedS3?: StoredStorageConfig | null,
  ifNoneMatch?: string | null,
): Promise<Response | null> {
  const applyHeaders = (sourceHeaders: Headers) => {
    const headers = buildSafeBlobHeaders(sourceHeaders);
    if (cacheControl) {
      headers.set("Cache-Control", cacheControl);
    }
    return headers;
  };

  const r2 = resolveR2Bucket(env);
  if (r2) {
    if (method === "HEAD") {
      const headObj = await r2.bucket.head(key);
      if (headObj) {
        const sourceHeaders = new Headers();
        if (typeof headObj.writeHttpMetadata === "function") {
          headObj.writeHttpMetadata(sourceHeaders);
        }
        if (headObj.httpEtag) sourceHeaders.set("ETag", headObj.httpEtag);
        sourceHeaders.set("Content-Length", String(headObj.size));
        if (isGenericBinaryMime(sourceHeaders.get("content-type"))) {
          try {
            const rangeObj = await r2.bucket.get(key, { range: { offset: 0, length: 16 } });
            if (rangeObj) {
              const headBytes = new Uint8Array(await rangeObj.arrayBuffer()).subarray(0, 16);
              const detected = sniffImageMimeFromBytes(headBytes);
              if (detected) {
                sourceHeaders.set("Content-Type", detected.mimeType);
              }
            }
          } catch {
            // Keep existing metadata if range read is unsupported
          }
        }
        return new Response(null, { status: 200, headers: applyHeaders(sourceHeaders) });
      }
      return serveSiteAssetFromD1(key, method, env, applyHeaders, ifNoneMatch);
    }
    const obj = await r2.bucket.get(key);
    if (obj) {
      const sourceHeaders = new Headers();
      if (typeof obj.writeHttpMetadata === "function") {
        obj.writeHttpMetadata(sourceHeaders);
      } else if (obj.httpMetadata?.contentType) {
        sourceHeaders.set("Content-Type", obj.httpMetadata.contentType);
      }
      if (obj.httpEtag) sourceHeaders.set("ETag", obj.httpEtag);
      if (typeof obj.size === "number") sourceHeaders.set("Content-Length", String(obj.size));
      let responseBody: ReadableStream<Uint8Array> | Uint8Array | null = obj.body;
      if (isGenericBinaryMime(sourceHeaders.get("content-type"))) {
        const sniffed = await sniffBlobBodyMime(obj.body);
        responseBody = sniffed.body;
        if (sniffed.detected) {
          sourceHeaders.set("Content-Type", sniffed.detected.mimeType);
        }
      }
      return new Response(responseBody as BodyInit | null, {
        status: 200,
        headers: applyHeaders(sourceHeaders),
      });
    }
    return serveSiteAssetFromD1(key, method, env, applyHeaders, ifNoneMatch);
  }

  const s3Cfg = preloadedS3 !== undefined ? preloadedS3 : await readCachedS3Config(env.DB);
  if (s3Cfg?.s3Endpoint && s3Cfg.s3Bucket && s3Cfg.s3AccessKeyId && s3Cfg.s3SecretAccessKey) {
    const res = await fetchS3Object(s3Cfg, key, method);
    if (res) {
      if (method === "GET" && isGenericBinaryMime(res.headers.get("content-type"))) {
        const sourceHeaders = new Headers(res.headers);
        const sniffed = await sniffBlobBodyMime(res.body);
        if (sniffed.detected) {
          sourceHeaders.set("Content-Type", sniffed.detected.mimeType);
        }
        return new Response(sniffed.body as BodyInit | null, {
          status: 200,
          headers: applyHeaders(sourceHeaders),
        });
      }
      return new Response(method === "HEAD" ? null : res.body, {
        status: 200,
        headers: applyHeaders(res.headers),
      });
    }
  }

  return serveSiteAssetFromD1(key, method, env, applyHeaders, ifNoneMatch);
}

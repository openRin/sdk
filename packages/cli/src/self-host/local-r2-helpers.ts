import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export interface StoredObjectMeta {
  key: string;
  version: string;
  size: number;
  etag: string;
  httpEtag: string;
  uploaded: string;
  httpMetadata?: R2HTTPMetadata;
  customMetadata?: Record<string, string>;
  md5Hex: string;
}

function assertNoSymlinkEscape(realRoot: string, targetPath: string, key: string): void {
  let cursor = targetPath;
  while (cursor !== realRoot) {
    if (existsSync(cursor)) {
      const st = lstatSync(cursor);
      if (st.isSymbolicLink()) {
        throw new Error(`R2 object key traverses symlink: ${key}`);
      }
      const realCursor = realpathSync(cursor);
      if (realCursor !== realRoot && !realCursor.startsWith(`${realRoot}${sep}`)) {
        throw new Error(`R2 object key escapes storage root: ${key}`);
      }
      return;
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}

export function resolveSafePaths(
  objectsRoot: string,
  metaRoot: string,
  realObjectsRoot: string,
  realMetaRoot: string,
  key: string,
): { objectPath: string; metaPath: string } {
  if (!key || key.includes("\0") || key.includes("\\")) {
    throw new Error(`Invalid R2 object key: ${key}`);
  }
  const normalized = key.replace(/^\/+/, "");
  const segments = normalized.split("/");
  if (segments.length === 0 || segments.some((s) => !s || s === "." || s === "..")) {
    throw new Error(`Invalid R2 object key: ${key}`);
  }
  const objectPath = resolve(objectsRoot, normalized);
  const metaPath = resolve(metaRoot, `${normalized}.json`);
  if (!objectPath.startsWith(`${objectsRoot}${sep}`) || !metaPath.startsWith(`${metaRoot}${sep}`)) {
    throw new Error(`R2 object key escapes storage root: ${key}`);
  }
  assertNoSymlinkEscape(realObjectsRoot, objectPath, key);
  assertNoSymlinkEscape(realMetaRoot, metaPath, key);
  return { objectPath, metaPath };
}

export function normalizeHttpMetadata(
  input?: R2HTTPMetadata | Headers,
): R2HTTPMetadata | undefined {
  if (!input) return undefined;
  if (input instanceof Headers) {
    const out: R2HTTPMetadata = {};
    const ct = input.get("content-type");
    if (ct) out.contentType = ct;
    const cl = input.get("content-language");
    if (cl) out.contentLanguage = cl;
    const cd = input.get("content-disposition");
    if (cd) out.contentDisposition = cd;
    const ce = input.get("content-encoding");
    if (ce) out.contentEncoding = ce;
    const cc = input.get("cache-control");
    if (cc) out.cacheControl = cc;
    const exp = input.get("expires");
    if (exp) out.cacheExpiry = new Date(exp);
    return out;
  }
  return { ...input };
}

function stripEtagQuotes(etag: string): string {
  return etag.trim().replace(/^W\//i, "").replace(/^"|"$/g, "");
}

function parseHeaderDate(raw: string | null): Date | undefined {
  if (!raw) return undefined;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

export function isExclusiveCreate(onlyIf: R2Conditional | Headers | undefined): boolean {
  if (!onlyIf) return false;
  if (onlyIf instanceof Headers) {
    return onlyIf.get("if-none-match")?.trim() === "*";
  }
  return onlyIf.etagDoesNotMatch === "*";
}

export function checkOnlyIf(
  onlyIf: R2Conditional | Headers | undefined,
  existing: StoredObjectMeta | null,
): boolean {
  if (!onlyIf) return true;
  const cond: R2Conditional =
    onlyIf instanceof Headers
      ? {
          etagMatches: onlyIf.get("if-match") ?? undefined,
          etagDoesNotMatch: onlyIf.get("if-none-match") ?? undefined,
          uploadedBefore: parseHeaderDate(onlyIf.get("if-unmodified-since")),
          uploadedAfter: parseHeaderDate(onlyIf.get("if-modified-since")),
        }
      : onlyIf;

  if (cond.etagDoesNotMatch !== undefined) {
    if (cond.etagDoesNotMatch.trim() === "*" && existing !== null) return false;
    if (existing && stripEtagQuotes(cond.etagDoesNotMatch) === stripEtagQuotes(existing.etag)) {
      return false;
    }
  }
  if (cond.etagMatches !== undefined) {
    if (!existing) return false;
    if (
      cond.etagMatches.trim() !== "*" &&
      stripEtagQuotes(cond.etagMatches) !== stripEtagQuotes(existing.etag)
    ) {
      return false;
    }
  }
  if (cond.uploadedBefore && existing && new Date(existing.uploaded) >= cond.uploadedBefore) {
    return false;
  }
  if (cond.uploadedAfter && existing && new Date(existing.uploaded) <= cond.uploadedAfter) {
    return false;
  }
  return true;
}

export function readStoredMeta(metaPath: string): StoredObjectMeta | null {
  if (!existsSync(metaPath)) return null;
  try {
    return JSON.parse(readFileSync(metaPath, "utf8")) as StoredObjectMeta;
  } catch {
    return null;
  }
}

export function walkMetaFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      walkMetaFiles(full, out);
    } else if (st.isFile() && entry.endsWith(".json") && !entry.startsWith(".tmp-")) {
      out.push(full);
    }
  }
}

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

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

export function resolveSafePaths(
  rootDir: string,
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
  const objectsRoot = resolve(rootDir, "objects");
  const metaRoot = resolve(rootDir, "meta");
  const objectPath = resolve(objectsRoot, normalized);
  const metaPath = resolve(metaRoot, `${normalized}.json`);
  if (!objectPath.startsWith(`${objectsRoot}${sep}`) || !metaPath.startsWith(`${metaRoot}${sep}`)) {
    throw new Error(`R2 object key escapes storage root: ${key}`);
  }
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
        }
      : onlyIf;

  if (cond.etagDoesNotMatch !== undefined) {
    if (cond.etagDoesNotMatch === "*" && existing !== null) return false;
    if (existing && stripEtagQuotes(cond.etagDoesNotMatch) === stripEtagQuotes(existing.etag)) {
      return false;
    }
  }
  if (cond.etagMatches !== undefined) {
    if (!existing) return false;
    if (
      cond.etagMatches !== "*" &&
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

export async function toUint8Array(
  value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob,
): Promise<Uint8Array> {
  if (value === null) return new Uint8Array(0);
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof Blob) return new Uint8Array(await value.arrayBuffer());
  const buf = await new Response(value).arrayBuffer();
  return new Uint8Array(buf);
}

function hexToArrayBuffer(hex: string): ArrayBuffer {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes.buffer;
}

export function buildR2Object(meta: StoredObjectMeta): R2Object {
  const md5Buf = hexToArrayBuffer(meta.md5Hex);
  const checksums: R2Checksums = {
    md5: md5Buf,
    toJSON: () => ({ md5: meta.md5Hex }),
  };
  return {
    key: meta.key,
    version: meta.version,
    size: meta.size,
    etag: meta.etag,
    httpEtag: meta.httpEtag,
    checksums,
    uploaded: new Date(meta.uploaded),
    httpMetadata: meta.httpMetadata,
    customMetadata: meta.customMetadata,
    storageClass: "Standard",
    writeHttpMetadata(headers: Headers) {
      const hm = meta.httpMetadata;
      if (!hm) return;
      if (hm.contentType) headers.set("content-type", hm.contentType);
      if (hm.contentLanguage) headers.set("content-language", hm.contentLanguage);
      if (hm.contentDisposition) headers.set("content-disposition", hm.contentDisposition);
      if (hm.contentEncoding) headers.set("content-encoding", hm.contentEncoding);
      if (hm.cacheControl) headers.set("cache-control", hm.cacheControl);
      if (hm.cacheExpiry) headers.set("expires", new Date(hm.cacheExpiry).toUTCString());
    },
  };
}

export function buildR2ObjectBody(meta: StoredObjectMeta, bytes: Uint8Array): R2ObjectBody {
  const base = buildR2Object(meta);
  let consumed = false;
  const copyBytes = () => {
    const out = new Uint8Array(bytes.byteLength);
    out.set(bytes);
    return out;
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      consumed = true;
      if (bytes.byteLength > 0) controller.enqueue(copyBytes());
      controller.close();
    },
  });
  return {
    ...base,
    writeHttpMetadata: base.writeHttpMetadata,
    body,
    get bodyUsed() {
      return consumed;
    },
    async arrayBuffer() {
      consumed = true;
      return copyBytes().buffer;
    },
    async bytes() {
      consumed = true;
      return copyBytes();
    },
    async text() {
      consumed = true;
      return new TextDecoder().decode(bytes);
    },
    async json<T>() {
      consumed = true;
      return JSON.parse(new TextDecoder().decode(bytes)) as T;
    },
    async blob() {
      consumed = true;
      return new Blob([copyBytes()], { type: meta.httpMetadata?.contentType });
    },
  };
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
    const st = statSync(full);
    if (st.isDirectory()) {
      walkMetaFiles(full, out);
    } else if (entry.endsWith(".json")) {
      out.push(full);
    }
  }
}

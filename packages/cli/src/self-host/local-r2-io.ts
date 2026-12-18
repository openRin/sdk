import type { StoredObjectMeta } from "./local-r2-helpers.ts";

export async function writeValueToTempFile(
  tmpPath: string,
  value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob,
): Promise<{ size: number; md5Hex: string }> {
  const hasher = new Bun.CryptoHasher("md5");
  const writer = Bun.file(tmpPath).writer();
  let size = 0;

  const writeChunk = (chunk: Uint8Array) => {
    if (chunk.byteLength === 0) return;
    hasher.update(chunk);
    writer.write(chunk);
    size += chunk.byteLength;
  };

  try {
    if (value === null) {
      // Empty 0-byte object
    } else if (typeof value === "string") {
      writeChunk(new TextEncoder().encode(value));
    } else if (value instanceof Uint8Array) {
      writeChunk(value);
    } else if (value instanceof ArrayBuffer) {
      writeChunk(new Uint8Array(value));
    } else if (ArrayBuffer.isView(value)) {
      writeChunk(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    } else if (value instanceof Blob) {
      const reader = value.stream().getReader();
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        if (chunk) writeChunk(chunk);
      }
    } else {
      const reader = value.getReader();
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        if (chunk instanceof Uint8Array) {
          writeChunk(chunk);
        } else if (chunk instanceof ArrayBuffer) {
          writeChunk(new Uint8Array(chunk));
        } else if (ArrayBuffer.isView(chunk)) {
          writeChunk(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        } else if (typeof chunk === "string") {
          writeChunk(new TextEncoder().encode(chunk));
        }
      }
    }
    await writer.end();
    return { size, md5Hex: hasher.digest("hex") };
  } catch (err) {
    try {
      await writer.end();
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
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

export function buildR2Object(meta: StoredObjectMeta, range?: R2Range): R2Object {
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
    ...(range ? { range } : {}),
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

function resolveSliceBounds(
  totalSize: number,
  range?: R2Range | Headers,
): { start: number; end: number; resolvedRange?: R2Range } {
  if (!range || range instanceof Headers) {
    return { start: 0, end: totalSize };
  }
  if ("suffix" in range) {
    const len = Math.max(0, Math.min(totalSize, range.suffix));
    const start = totalSize - len;
    return { start, end: totalSize, resolvedRange: { offset: start, length: len } };
  }
  const offset = Math.max(0, Math.min(totalSize, range.offset ?? 0));
  const end =
    range.length !== undefined
      ? Math.min(totalSize, offset + Math.max(0, range.length))
      : totalSize;
  return { start: offset, end, resolvedRange: { offset, length: end - offset } };
}

export function buildR2ObjectBody(
  meta: StoredObjectMeta,
  objectPath: string,
  range?: R2Range | Headers,
): R2ObjectBody {
  const { start, end, resolvedRange } = resolveSliceBounds(meta.size, range);
  const base = buildR2Object(meta, resolvedRange);
  const blobView = () => {
    const file = Bun.file(objectPath);
    return start === 0 && end === meta.size ? file : file.slice(start, end);
  };

  let consumed = false;
  let cachedBody: ReadableStream<Uint8Array> | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  function getOrCreateBody(): ReadableStream<Uint8Array> {
    if (cachedBody) return cachedBody;
    cachedBody = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          consumed = true;
          if (!reader) {
            reader = blobView().stream().getReader();
          }
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          if (value) controller.enqueue(value);
        },
        async cancel(reason) {
          consumed = true;
          if (reader) {
            await reader.cancel(reason);
          }
        },
      },
      { highWaterMark: 0 },
    );
    return cachedBody;
  }

  return {
    ...base,
    writeHttpMetadata: base.writeHttpMetadata,
    get body() {
      return getOrCreateBody();
    },
    get bodyUsed() {
      return consumed;
    },
    async arrayBuffer() {
      consumed = true;
      return blobView().arrayBuffer();
    },
    async bytes() {
      consumed = true;
      return blobView().bytes();
    },
    async text() {
      consumed = true;
      return blobView().text();
    },
    async json<T>() {
      consumed = true;
      return JSON.parse(await blobView().text()) as T;
    },
    async blob() {
      consumed = true;
      const buf = await blobView().arrayBuffer();
      return new Blob([buf], { type: meta.httpMetadata?.contentType });
    },
  };
}

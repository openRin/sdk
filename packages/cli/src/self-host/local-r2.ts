import {
  existsSync,
  linkSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
  checkOnlyIf,
  isExclusiveCreate,
  normalizeHttpMetadata,
  readStoredMeta,
  resolveSafePaths,
  type StoredObjectMeta,
  walkMetaFiles,
} from "./local-r2-helpers.ts";
import {
  buildR2Object,
  buildR2ObjectBody,
  toUint8Array,
  writeValueToTempFile,
} from "./local-r2-io.ts";

function atomicWriteJson(targetPath: string, data: unknown): void {
  const tmpPath = join(dirname(targetPath), `.tmp-${crypto.randomUUID()}`);
  try {
    writeFileSync(tmpPath, JSON.stringify(data), "utf8");
    renameSync(tmpPath, targetPath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

export function createLocalR2Bucket(rootDir: string): R2Bucket {
  const resolvedRoot = resolve(rootDir);
  const objectsRoot = resolve(resolvedRoot, "objects");
  const metaRoot = resolve(resolvedRoot, "meta");
  mkdirSync(objectsRoot, { recursive: true });
  mkdirSync(metaRoot, { recursive: true });
  const realObjectsRoot = realpathSync(objectsRoot);
  const realMetaRoot = realpathSync(metaRoot);

  const multipartStore = new Map<
    string,
    { key: string; options?: R2MultipartOptions; parts: Map<number, Uint8Array> }
  >();

  function safePaths(key: string) {
    return resolveSafePaths(objectsRoot, metaRoot, realObjectsRoot, realMetaRoot, key);
  }

  async function writeObject(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob,
    options?: R2PutOptions,
  ): Promise<R2Object | null> {
    const { objectPath, metaPath } = safePaths(key);
    const existing = readStoredMeta(metaPath);
    if (!checkOnlyIf(options?.onlyIf, existing)) {
      return null;
    }

    mkdirSync(dirname(objectPath), { recursive: true });
    mkdirSync(dirname(metaPath), { recursive: true });

    const tmpObjectPath = join(dirname(objectPath), `.tmp-${crypto.randomUUID()}`);
    let size: number;
    let md5Hex: string;
    try {
      ({ size, md5Hex } = await writeValueToTempFile(tmpObjectPath, value));
    } catch (err) {
      rmSync(tmpObjectPath, { force: true });
      throw err;
    }

    const meta: StoredObjectMeta = {
      key,
      version: crypto.randomUUID(),
      size,
      etag: md5Hex,
      httpEtag: `"${md5Hex}"`,
      uploaded: new Date().toISOString(),
      httpMetadata: normalizeHttpMetadata(options?.httpMetadata),
      customMetadata: options?.customMetadata ? { ...options.customMetadata } : undefined,
      md5Hex,
    };

    if (isExclusiveCreate(options?.onlyIf)) {
      try {
        linkSync(tmpObjectPath, objectPath);
      } catch (err) {
        rmSync(tmpObjectPath, { force: true });
        if ((err as NodeJS.ErrnoException).code === "EEXIST") return null;
        throw err;
      }
      rmSync(tmpObjectPath, { force: true });
      try {
        atomicWriteJson(metaPath, meta);
      } catch (err) {
        rmSync(objectPath, { force: true });
        throw err;
      }
      return buildR2Object(meta);
    }

    if (options?.onlyIf && !checkOnlyIf(options.onlyIf, readStoredMeta(metaPath))) {
      rmSync(tmpObjectPath, { force: true });
      return null;
    }

    try {
      renameSync(tmpObjectPath, objectPath);
      atomicWriteJson(metaPath, meta);
    } catch (err) {
      rmSync(tmpObjectPath, { force: true });
      throw err;
    }

    return buildR2Object(meta);
  }

  const bucket = {
    async head(key: string): Promise<R2Object | null> {
      const { objectPath, metaPath } = safePaths(key);
      if (!existsSync(objectPath)) return null;
      const meta = readStoredMeta(metaPath);
      return meta ? buildR2Object(meta) : null;
    },

    async get(key: string, options?: R2GetOptions): Promise<R2ObjectBody | R2Object | null> {
      const { objectPath, metaPath } = safePaths(key);
      if (!existsSync(objectPath)) return null;
      const meta = readStoredMeta(metaPath);
      if (!meta) return null;
      if (!checkOnlyIf(options?.onlyIf, meta)) {
        return buildR2Object(meta);
      }
      return buildR2ObjectBody(meta, objectPath, options?.range);
    },

    async put(
      key: string,
      value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob,
      options?: R2PutOptions,
    ): Promise<R2Object | null> {
      return writeObject(key, value, options);
    },

    async delete(keys: string | string[]): Promise<void> {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) {
        const { objectPath, metaPath } = safePaths(key);
        rmSync(metaPath, { force: true });
        rmSync(objectPath, { force: true });
      }
    },

    async list(options?: R2ListOptions): Promise<R2Objects> {
      const prefix = options?.prefix ?? "";
      const delimiter = options?.delimiter;
      const limit = Math.max(1, Math.min(options?.limit ?? 1000, 1000));
      const startAfterKey = options?.cursor
        ? Buffer.from(options.cursor, "base64url").toString("utf8")
        : options?.startAfter;

      const metaFiles: string[] = [];
      walkMetaFiles(metaRoot, metaFiles);

      const candidates: Array<{ key: string; file: string }> = [];
      for (const file of metaFiles) {
        const key = relative(metaRoot, file)
          .replaceAll("\\", "/")
          .replace(/\.json$/, "");
        if (prefix && !key.startsWith(prefix)) continue;
        if (startAfterKey && key <= startAfterKey) continue;
        candidates.push({ key, file });
      }
      candidates.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

      const objects: R2Object[] = [];
      const delimitedSet = new Set<string>();
      let truncated = false;
      let lastReturnedKey = "";

      for (const { key, file } of candidates) {
        if (delimiter) {
          const rest = key.slice(prefix.length);
          const idx = rest.indexOf(delimiter);
          if (idx !== -1) {
            const commonPrefix = prefix + rest.slice(0, idx + delimiter.length);
            if (delimitedSet.has(commonPrefix)) {
              lastReturnedKey = key;
              continue;
            }
            if (objects.length + delimitedSet.size >= limit) {
              truncated = true;
              break;
            }
            delimitedSet.add(commonPrefix);
            lastReturnedKey = key;
            continue;
          }
        }
        if (objects.length + delimitedSet.size >= limit) {
          truncated = true;
          break;
        }
        const meta = readStoredMeta(file);
        if (!meta) continue;
        if (meta.key !== key) meta.key = key;
        objects.push(buildR2Object(meta));
        lastReturnedKey = key;
      }

      const delimitedPrefixes = [...delimitedSet].sort();
      return truncated
        ? {
            objects,
            truncated: true,
            cursor: Buffer.from(lastReturnedKey, "utf8").toString("base64url"),
            delimitedPrefixes,
          }
        : { objects, truncated: false, delimitedPrefixes };
    },

    async createMultipartUpload(
      key: string,
      options?: R2MultipartOptions,
    ): Promise<R2MultipartUpload> {
      safePaths(key);
      const uploadId = crypto.randomUUID();
      multipartStore.set(uploadId, { key, options, parts: new Map() });
      return bucket.resumeMultipartUpload(key, uploadId);
    },

    resumeMultipartUpload(key: string, uploadId: string): R2MultipartUpload {
      return {
        key,
        uploadId,
        async uploadPart(partNumber, value) {
          const state = multipartStore.get(uploadId);
          if (!state || state.key !== key) {
            throw new Error(`Unknown multipart upload: ${uploadId}`);
          }
          const bytes = await toUint8Array(value);
          state.parts.set(partNumber, bytes);
          const etag = new Bun.CryptoHasher("md5").update(bytes).digest("hex");
          return { partNumber, etag };
        },
        async abort() {
          multipartStore.delete(uploadId);
        },
        async complete(uploadedParts) {
          const state = multipartStore.get(uploadId);
          if (!state || state.key !== key) {
            throw new Error(`Unknown multipart upload: ${uploadId}`);
          }
          const ordered = uploadedParts.slice().sort((a, b) => a.partNumber - b.partNumber);
          const chunks = ordered.map((p) => {
            const chunk = state.parts.get(p.partNumber);
            if (!chunk) {
              throw new Error(`Missing multipart part ${p.partNumber} for upload ${uploadId}`);
            }
            return chunk;
          });
          const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
          const merged = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
          }
          multipartStore.delete(uploadId);
          const obj = await writeObject(key, merged, {
            httpMetadata: state.options?.httpMetadata,
            customMetadata: state.options?.customMetadata,
          });
          if (!obj) throw new Error(`Multipart upload complete failed for key: ${key}`);
          return obj;
        },
      };
    },
  };

  return bucket as unknown as R2Bucket;
}

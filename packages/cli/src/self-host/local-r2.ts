import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import {
  buildR2Object,
  buildR2ObjectBody,
  checkOnlyIf,
  normalizeHttpMetadata,
  readStoredMeta,
  resolveSafePaths,
  type StoredObjectMeta,
  toUint8Array,
  walkMetaFiles,
} from "./local-r2-helpers.ts";

export function createLocalR2Bucket(rootDir: string): R2Bucket {
  const resolvedRoot = resolve(rootDir);
  const objectsRoot = resolve(resolvedRoot, "objects");
  const metaRoot = resolve(resolvedRoot, "meta");
  mkdirSync(objectsRoot, { recursive: true });
  mkdirSync(metaRoot, { recursive: true });

  const multipartStore = new Map<
    string,
    { key: string; options?: R2MultipartOptions; parts: Map<number, Uint8Array> }
  >();

  async function writeObject(
    key: string,
    bytes: Uint8Array,
    options?: R2PutOptions,
  ): Promise<R2Object | null> {
    const { objectPath, metaPath } = resolveSafePaths(resolvedRoot, key);
    const existing = readStoredMeta(metaPath);
    if (!checkOnlyIf(options?.onlyIf, existing)) {
      return null;
    }

    const md5Hex = new Bun.CryptoHasher("md5").update(bytes).digest("hex");
    const meta: StoredObjectMeta = {
      key,
      version: crypto.randomUUID(),
      size: bytes.byteLength,
      etag: md5Hex,
      httpEtag: `"${md5Hex}"`,
      uploaded: new Date().toISOString(),
      httpMetadata: normalizeHttpMetadata(options?.httpMetadata),
      customMetadata: options?.customMetadata ? { ...options.customMetadata } : undefined,
      md5Hex,
    };

    mkdirSync(dirname(objectPath), { recursive: true });
    mkdirSync(dirname(metaPath), { recursive: true });

    const exclusiveCreate =
      options?.onlyIf &&
      !(options.onlyIf instanceof Headers) &&
      options.onlyIf.etagDoesNotMatch === "*";

    if (exclusiveCreate) {
      try {
        writeFileSync(metaPath, JSON.stringify(meta), { flag: "wx" });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") return null;
        throw err;
      }
      try {
        writeFileSync(objectPath, bytes);
      } catch (err) {
        rmSync(metaPath, { force: true });
        throw err;
      }
    } else {
      writeFileSync(objectPath, bytes);
      writeFileSync(metaPath, JSON.stringify(meta));
    }

    return buildR2Object(meta);
  }

  const bucket = {
    async head(key: string): Promise<R2Object | null> {
      const { objectPath, metaPath } = resolveSafePaths(resolvedRoot, key);
      if (!existsSync(objectPath)) return null;
      const meta = readStoredMeta(metaPath);
      return meta ? buildR2Object(meta) : null;
    },

    async get(key: string, options?: R2GetOptions): Promise<R2ObjectBody | R2Object | null> {
      const { objectPath, metaPath } = resolveSafePaths(resolvedRoot, key);
      if (!existsSync(objectPath)) return null;
      const meta = readStoredMeta(metaPath);
      if (!meta) return null;
      if (!checkOnlyIf(options?.onlyIf, meta)) {
        return buildR2Object(meta);
      }
      const bytes = new Uint8Array(readFileSync(objectPath));
      return buildR2ObjectBody(meta, bytes);
    },

    async put(
      key: string,
      value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob,
      options?: R2PutOptions,
    ): Promise<R2Object | null> {
      const bytes = await toUint8Array(value);
      return writeObject(key, bytes, options);
    },

    async delete(keys: string | string[]): Promise<void> {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) {
        const { objectPath, metaPath } = resolveSafePaths(resolvedRoot, key);
        rmSync(objectPath, { force: true });
        rmSync(metaPath, { force: true });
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

      const metas: StoredObjectMeta[] = [];
      for (const file of metaFiles) {
        const meta = readStoredMeta(file);
        if (!meta) continue;
        const derivedKey = relative(metaRoot, file)
          .replaceAll("\\", "/")
          .replace(/\.json$/, "");
        if (meta.key !== derivedKey) meta.key = derivedKey;
        if (prefix && !meta.key.startsWith(prefix)) continue;
        if (startAfterKey && meta.key <= startAfterKey) continue;
        metas.push(meta);
      }
      metas.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

      const objects: R2Object[] = [];
      const delimitedSet = new Set<string>();
      let truncated = false;
      let lastKey = "";

      for (const meta of metas) {
        if (delimiter) {
          const rest = meta.key.slice(prefix.length);
          const idx = rest.indexOf(delimiter);
          if (idx !== -1) {
            delimitedSet.add(prefix + rest.slice(0, idx + delimiter.length));
            continue;
          }
        }
        if (objects.length >= limit) {
          truncated = true;
          break;
        }
        objects.push(buildR2Object(meta));
        lastKey = meta.key;
      }

      const delimitedPrefixes = [...delimitedSet].sort();
      return truncated
        ? {
            objects,
            truncated: true,
            cursor: Buffer.from(lastKey, "utf8").toString("base64url"),
            delimitedPrefixes,
          }
        : { objects, truncated: false, delimitedPrefixes };
    },

    async createMultipartUpload(
      key: string,
      options?: R2MultipartOptions,
    ): Promise<R2MultipartUpload> {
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
          if (!state) throw new Error(`Unknown multipart upload: ${uploadId}`);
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
          if (!state) throw new Error(`Unknown multipart upload: ${uploadId}`);
          const chunks = uploadedParts
            .slice()
            .sort((a, b) => a.partNumber - b.partNumber)
            .map((p) => state.parts.get(p.partNumber) ?? new Uint8Array(0));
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

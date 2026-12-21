import { existsSync, realpathSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
};

function resolveContentType(filePath: string, bunFileType: string): string {
  const ext = extname(filePath).toLowerCase();
  if (MIME_TYPES[ext]) return MIME_TYPES[ext]!;
  return bunFileType || "application/octet-stream";
}

function resolveCacheControl(pathname: string, filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".html" || ext === ".htm") {
    return "no-cache, must-revalidate";
  }
  if (
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/fonts/") ||
    pathname.startsWith("/admin/assets/")
  ) {
    return "public, max-age=31536000, immutable";
  }
  return "public, max-age=3600";
}

function isWithinRoot(realRoot: string, targetPath: string): boolean {
  try {
    const resolvedReal = realpathSync(targetPath);
    return resolvedReal === realRoot || resolvedReal.startsWith(`${realRoot}${sep}`);
  } catch {
    return false;
  }
}

function resolveSafeFile(
  assetsRoot: string,
  realRoot: string,
  pathname: string,
): { filePath: string; size: number; mtimeMs: number } | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) {
    return null;
  }

  const trimmed = decoded.replace(/^\/+/, "");
  const segments = trimmed ? trimmed.split("/") : [];
  if (segments.some((s) => s === "." || s === "..")) {
    return null;
  }

  const candidate = trimmed ? resolve(assetsRoot, trimmed) : assetsRoot;
  if (candidate !== assetsRoot && !candidate.startsWith(`${assetsRoot}${sep}`)) {
    return null;
  }

  if (!existsSync(candidate)) return null;

  try {
    const st = statSync(candidate);
    if (st.isFile()) {
      if (!isWithinRoot(realRoot, candidate)) return null;
      return { filePath: candidate, size: st.size, mtimeMs: st.mtimeMs };
    }
    if (st.isDirectory()) {
      const indexFile = resolve(candidate, "index.html");
      if (existsSync(indexFile)) {
        const indexStat = statSync(indexFile);
        if (indexStat.isFile() && isWithinRoot(realRoot, indexFile)) {
          return { filePath: indexFile, size: indexStat.size, mtimeMs: indexStat.mtimeMs };
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

function splitIfNoneMatchHeader(headerVal: string): string[] {
  const tokens: string[] = [];
  let start = 0;
  let inQuotes = false;
  let escaped = false;
  for (let i = 0; i < headerVal.length; i += 1) {
    const ch = headerVal[i];
    if (inQuotes) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inQuotes = false;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      const part = headerVal.slice(start, i).trim();
      if (part) tokens.push(part);
      start = i + 1;
    }
  }
  const tail = headerVal.slice(start).trim();
  if (tail) tokens.push(tail);
  return tokens;
}

function matchesIfNoneMatch(headerVal: string | null, etag: string): boolean {
  if (!headerVal) return false;
  if (headerVal.trim() === "*") return true;
  const bare = etag.replace(/^W\//, "");
  return splitIfNoneMatchHeader(headerVal).some(
    (token) => token === etag || token.replace(/^W\//, "") === bare,
  );
}

export function createLocalAssetsFetcher(assetsDir: string): Fetcher {
  const assetsRoot = resolve(assetsDir);
  const realRoot = existsSync(assetsRoot) ? realpathSync(assetsRoot) : assetsRoot;

  const fetcher = {
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const request = input instanceof Request ? input : new Request(input, init);
      const method = request.method.toUpperCase();
      if (method !== "GET" && method !== "HEAD") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: { Allow: "GET, HEAD" },
        });
      }

      const url = new URL(request.url);
      const resolved = resolveSafeFile(assetsRoot, realRoot, url.pathname);
      if (!resolved) {
        return new Response("Not Found", { status: 404 });
      }

      const { filePath, size, mtimeMs } = resolved;
      const etag = `W/"${size}-${Math.trunc(mtimeMs)}"`;
      const cacheControl = resolveCacheControl(url.pathname, filePath);

      if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
        return new Response(null, {
          status: 304,
          headers: { ETag: etag, "Cache-Control": cacheControl },
        });
      }

      const file = Bun.file(filePath);
      const headers = new Headers({
        "Content-Type": resolveContentType(filePath, file.type),
        "Content-Length": String(size),
        ETag: etag,
        "Cache-Control": cacheControl,
      });

      if (method === "HEAD") {
        return new Response(null, { status: 200, headers });
      }

      return new Response(file, { status: 200, headers });
    },
  };

  return fetcher as unknown as Fetcher;
}

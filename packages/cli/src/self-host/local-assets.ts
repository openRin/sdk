import { existsSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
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
  if (
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/fonts/") ||
    pathname.startsWith("/admin/assets/")
  ) {
    return "public, max-age=31536000, immutable";
  }
  if (extname(filePath).toLowerCase() === ".html") {
    return "no-cache, must-revalidate";
  }
  return "public, max-age=3600";
}

function resolveSafeFile(assetsRoot: string, pathname: string): string | null {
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

  if (existsSync(candidate)) {
    const st = statSync(candidate);
    if (st.isFile()) return candidate;
    if (st.isDirectory()) {
      const indexFile = resolve(candidate, "index.html");
      if (existsSync(indexFile) && statSync(indexFile).isFile()) {
        return indexFile;
      }
    }
  }
  return null;
}

function matchesIfNoneMatch(headerVal: string | null, etag: string): boolean {
  if (!headerVal) return false;
  if (headerVal.trim() === "*") return true;
  const bare = etag.replace(/^W\//, "");
  return headerVal.split(",").some((part) => {
    const token = part.trim();
    return token === etag || token.replace(/^W\//, "") === bare;
  });
}

export function createLocalAssetsFetcher(assetsDir: string): Fetcher {
  const assetsRoot = resolve(assetsDir);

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
      const filePath = resolveSafeFile(assetsRoot, url.pathname);
      if (!filePath) {
        return new Response("Not Found", { status: 404 });
      }

      const st = statSync(filePath);
      const etag = `W/"${st.size}-${Math.trunc(st.mtimeMs)}"`;
      const file = Bun.file(filePath);

      const headers = new Headers({
        "Content-Type": resolveContentType(filePath, file.type),
        "Content-Length": String(st.size),
        ETag: etag,
        "Cache-Control": resolveCacheControl(url.pathname, filePath),
      });

      if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
        return new Response(null, { status: 304, headers });
      }

      if (method === "HEAD") {
        return new Response(null, { status: 200, headers });
      }

      return new Response(file, { status: 200, headers });
    },
  };

  return fetcher as unknown as Fetcher;
}

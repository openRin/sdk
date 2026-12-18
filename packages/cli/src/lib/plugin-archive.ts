import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

function readTarString(buf: Uint8Array, start: number, len: number): string {
  let end = start;
  const max = start + len;
  while (end < max && buf[end] !== 0) {
    end += 1;
  }
  return new TextDecoder().decode(buf.subarray(start, end));
}

function readTarOctal(buf: Uint8Array, start: number, len: number): number {
  const text = readTarString(buf, start, len).trim();
  if (!text) return 0;
  return Number.parseInt(text, 8) || 0;
}

function sanitizeExtractedPath(rawName: string): string | null {
  const normalized = rawName.replaceAll("\\", "/").replace(/^\.\//, "");
  const rawSegments = normalized.split("/");
  if (rawSegments.some((seg) => seg === "..")) {
    throw new Error(`Unsafe tar entry path: "${rawName}"`);
  }
  const slashIdx = normalized.indexOf("/");
  if (slashIdx === -1) return null;
  const inner = normalized.slice(slashIdx + 1).replace(/^\/+|\/+$/g, "");
  if (!inner) return null;
  const segments = inner.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new Error(`Unsafe tar entry path: "${rawName}"`);
  }
  return segments.join("/");
}

export async function extractTarGz(tarGzBytes: Uint8Array, destDir: string): Promise<void> {
  const tar = Bun.gunzipSync(tarGzBytes as Uint8Array<ArrayBuffer>);
  mkdirSync(destDir, { recursive: true });

  let offset = 0;
  let paxPath: string | null = null;
  let gnuLongName: string | null = null;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;

    if (header.every((b) => b === 0)) {
      break;
    }

    const name = readTarString(header, 0, 100);
    const size = readTarOctal(header, 124, 12);
    if (offset + size > tar.length) {
      throw new Error("Truncated tar archive entry");
    }
    const typeFlag = String.fromCharCode(header[156] || 48);
    const prefix = readTarString(header, 345, 155);
    const fullRawName = paxPath ?? gnuLongName ?? (prefix ? `${prefix}/${name}` : name);
    paxPath = null;
    gnuLongName = null;

    const paddedSize = Math.ceil(size / 512) * 512;
    const content = tar.subarray(offset, offset + size);
    offset += paddedSize;

    if (typeFlag === "L") {
      gnuLongName = new TextDecoder().decode(content).replace(/\0+$/, "");
      continue;
    }

    if (typeFlag === "x" || typeFlag === "g") {
      const paxText = new TextDecoder().decode(content);
      for (const line of paxText.split("\n")) {
        const eq = line.indexOf("=");
        if (eq !== -1 && line.slice(0, eq).endsWith(" path")) {
          paxPath = line.slice(eq + 1);
          break;
        }
      }
      continue;
    }

    if (typeFlag === "5" || fullRawName.endsWith("/")) {
      const relDir = sanitizeExtractedPath(fullRawName);
      if (relDir) {
        mkdirSync(resolve(destDir, relDir), { recursive: true });
      }
      continue;
    }

    if (typeFlag !== "0") {
      continue;
    }

    const relFile = sanitizeExtractedPath(fullRawName);
    if (!relFile) continue;

    const targetPath = resolve(destDir, relFile);
    mkdirSync(dirname(targetPath), { recursive: true });
    await Bun.write(targetPath, content);
  }
}

export async function downloadGitHubArchive(opts: {
  owner: string;
  repo: string;
  ref: string;
  rawSpec: string;
  destDir: string;
  githubToken?: string;
  fetchFn?: typeof fetch;
}): Promise<void> {
  const archiveUrl = `https://codeload.github.com/${opts.owner}/${opts.repo}/tar.gz/${encodeURIComponent(opts.ref)}`;
  const headers: Record<string, string> = { "User-Agent": "rin-plugin-fetcher" };
  if (opts.githubToken?.trim()) {
    headers.Authorization = `Bearer ${opts.githubToken.trim()}`;
  }
  const res = await (opts.fetchFn ?? fetch)(archiveUrl, { headers });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(
      `Failed to download plugin "${opts.rawSpec}" from ${archiveUrl} (HTTP ${res.status})`,
    );
  }
  const tarGzBytes = new Uint8Array(await res.arrayBuffer());
  await extractTarGz(tarGzBytes, opts.destDir);
}

import type { Role, UserDTO, UserStatus } from "@openrin/contracts";
import type { ServerErrorKey } from "@openrin/i18n/errors";
import type { EnvSpec, RouterContext } from "../host/router.ts";
import { AppError } from "./errors.ts";

export interface UserRowLike {
  id: number;
  username: string;
  display_name: string;
  email: string | null;
  avatar_url: string | null;
  role: string;
  status: string;
  created_at: string;
}

export function toUserDto(row: UserRowLike): UserDTO {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    email: row.email,
    avatarUrl: row.avatar_url,
    role: row.role as Role,
    status: row.status as UserStatus,
    createdAt: row.created_at,
  };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: XML 1.0 forbids these control characters
const INVALID_XML_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

export function stripInvalidXmlChars(value: string): string {
  return value.replace(INVALID_XML_CHAR_RE, "");
}

const XML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

export function escapeXml(value: string): string {
  return stripInvalidXmlChars(value).replace(/[&<>"']/g, (ch) => XML_ESCAPE_MAP[ch] ?? ch);
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function slugify(
  raw: string,
  fallback = "item",
  options?: { timestampFallback?: boolean },
): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (clean) return clean;
  return options?.timestampFallback ? `${fallback}-${Date.now()}` : fallback;
}

export function parseIdParam(
  c: RouterContext<EnvSpec>,
  paramName: string,
  errorKey: ServerErrorKey,
  opts?: { min?: number },
): number {
  const raw = c.req.param(paramName).trim();
  if (!/^-?\d+$/.test(raw)) {
    throw new AppError("BAD_REQUEST", 400, errorKey);
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || (opts?.min !== undefined && id < opts.min)) {
    throw new AppError("BAD_REQUEST", 400, errorKey);
  }
  return id;
}

const BLOCKED_HOSTNAME_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".home.arpa",
  ".localdomain",
];

const BLOCKED_EXACT_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.azure.internal",
  "metadata.ec2.internal",
  "metadata.oraclecloud.internal",
  "metadata.tencentyun.com",
  "instance-data",
]);

const CLOUD_METADATA_HOSTNAMES = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "metadata.azure.internal",
  "metadata.ec2.internal",
  "metadata.oraclecloud.internal",
  "metadata.tencentyun.com",
  "instance-data",
]);

function isCloudMetadataIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  // Link-local 169.254.0.0/16 (AWS/GCP/Azure/ECS metadata: 169.254.169.254, 169.254.170.2, etc.)
  if (a === 169 && b === 254) return true;
  // Alibaba Cloud metadata endpoint
  if (a === 100 && b === 100 && c === 100 && d === 200) return true;
  return false;
}

function parseIpv4IntPart(part: string): number | null {
  if (/^0x[0-9a-f]+$/i.test(part)) return Number.parseInt(part.slice(2), 16);
  if (/^0[0-7]+$/.test(part)) return Number.parseInt(part, 8);
  if (/^(0|[1-9]\d*)$/.test(part)) return Number.parseInt(part, 10);
  return null;
}

function parseAnyIpv4Octets(host: string): [number, number, number, number] | null {
  const strict = parseStrictDecimalIpv4(host);
  if (strict) return strict;
  const parts = host.split(".");
  if (parts.length < 1 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    const val = parseIpv4IntPart(part);
    if (val === null || !Number.isInteger(val) || val < 0) return null;
    nums.push(val);
  }
  const last = nums[nums.length - 1]!;
  let ip = 0;
  if (nums.length === 1) {
    if (last > 0xffffffff) return null;
    ip = last;
  } else if (nums.length === 2) {
    if (nums[0]! > 0xff || last > 0xffffff) return null;
    ip = nums[0]! * 0x1000000 + last;
  } else if (nums.length === 3) {
    if (nums[0]! > 0xff || nums[1]! > 0xff || last > 0xffff) return null;
    ip = nums[0]! * 0x1000000 + nums[1]! * 0x10000 + last;
  } else {
    if (nums.some((n) => n > 0xff)) return null;
    ip = nums[0]! * 0x1000000 + nums[1]! * 0x10000 + nums[2]! * 0x100 + last;
  }
  return [(ip >>> 24) & 0xff, (ip >>> 16) & 0xff, (ip >>> 8) & 0xff, ip & 0xff];
}

function isCloudMetadataIpv6(rawHost: string): boolean {
  const stripped = rawHost.replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  const h = expandIpv6(stripped);
  if (!h) return true;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  // AWS EC2 IPv6 IMDS (fd00:ec2::254 / fd00:ec2::/32)
  if (h0 === 0xfd00 && h1 === 0x0ec2) return true;
  // IPv6 link-local fe80::/10
  if ((h0 & 0xffc0) === 0xfe80) return true;

  const isEmbeddedMetadata = (hi: number, lo: number) =>
    isCloudMetadataIpv4Octets((hi >>> 8) & 0xff, hi & 0xff, (lo >>> 8) & 0xff, lo & 0xff);
  const zeroPrefix4 = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0;
  // ::a.b.c.d, ::ffff:a.b.c.d, ::ffff:0:a.b.c.d
  if (
    zeroPrefix4 &&
    ((h4 === 0 && h5 === 0) || (h4 === 0 && h5 === 0xffff) || (h4 === 0xffff && h5 === 0))
  ) {
    if (isEmbeddedMetadata(h6, h7)) return true;
  }
  // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
  if (
    h0 === 0x0064 &&
    h1 === 0xff9b &&
    ((h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) || h2 === 1)
  ) {
    if (isEmbeddedMetadata(h6, h7)) return true;
  }
  // 6to4 2002:aabb:ccdd::
  if (h0 === 0x2002 && isEmbeddedMetadata(h1, h2)) return true;
  return false;
}

export function isCloudMetadataHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (!host) return true;
  if (host.includes(":")) return isCloudMetadataIpv6(host);
  if (
    CLOUD_METADATA_HOSTNAMES.has(host) ||
    host.endsWith(".google.internal") ||
    host.endsWith(".metadata.goog") ||
    host.endsWith(".azure.internal") ||
    host.endsWith(".ec2.internal")
  ) {
    return true;
  }
  const octets = parseAnyIpv4Octets(host);
  if (octets && isCloudMetadataIpv4Octets(octets[0], octets[1], octets[2], octets[3])) {
    return true;
  }
  return false;
}

function isPrivateIpv4Octets(a: number, b: number, c: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function parseStrictDecimalIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    octets.push(num);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function isBlockedIpv4(host: string): boolean {
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return true;
  }
  const parts = host.split(".");
  if (
    parts.length >= 2 &&
    parts.length < 4 &&
    parts.every((part) => /^(\d+|0x[0-9a-f]+)$/i.test(part))
  ) {
    return true;
  }
  if (parts.length !== 4) return false;
  if (!parts.every((part) => /^(0|[1-9]\d{0,2}|0\d+|0x[0-9a-f]+)$/i.test(part))) {
    return false;
  }
  for (const part of parts) {
    if (part.length > 1 && part.startsWith("0")) {
      return true;
    }
  }
  const parsed = parseStrictDecimalIpv4(host);
  if (!parsed) return false;
  return isPrivateIpv4Octets(parsed[0], parsed[1], parsed[2]);
}

function parseHextetGroup(raw: string): number[] | null {
  if (!raw) return [];
  const parts = raw.split(":");
  const out: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    out.push(Number.parseInt(part, 16));
  }
  return out;
}

function expandIpv6(rawHost: string): number[] | null {
  const host = (
    rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost
  ).toLowerCase();
  if (!host.includes(":") || host.includes("%")) return null;

  let normalized = host;
  const lastColon = host.lastIndexOf(":");
  const tail = host.slice(lastColon + 1);
  if (tail.includes(".")) {
    const ipv4 = parseStrictDecimalIpv4(tail);
    if (!ipv4) return null;
    const hi = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const lo = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    normalized = `${host.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  if (halves.length === 1) {
    const groups = parseHextetGroup(halves[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseHextetGroup(halves[0]!);
  const right = parseHextetGroup(halves[1]!);
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6(rawHost: string): boolean {
  const h = expandIpv6(rawHost);
  if (!h) return true;

  const [h0, h1, h2, h3, h4, h5] = h as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const zeroPrefix4 = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0;

  // ::/96 (unspecified ::, loopback ::1, IPv4-compatible ::a.b.c.d)
  if (zeroPrefix4 && h4 === 0 && h5 === 0) return true;
  // ::ffff:0:0/96 (all IPv4-mapped ::ffff:*)
  if (zeroPrefix4 && h4 === 0 && h5 === 0xffff) return true;
  // ::ffff:0:0:0/96 (IPv4-translated ::ffff:0:*)
  if (zeroPrefix4 && h4 === 0xffff && h5 === 0) return true;
  // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
  if (
    h0 === 0x0064 &&
    h1 === 0xff9b &&
    ((h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) || h2 === 1)
  ) {
    return true;
  }
  // 100::/64 (discard-only)
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true;
  // 2001::/23 (IETF special / Teredo / benchmarking) & 2001:db8::/32 (documentation)
  if (h0 === 0x2001 && (h1 < 0x0200 || h1 === 0x0db8)) return true;
  // 2002::/16 (6to4)
  if (h0 === 0x2002) return true;
  // fc00::/7 (unique local), fe80::/10 (link-local), fec0::/10 (site-local), ff00::/8 (multicast)
  if ((h0 & 0xfe00) === 0xfc00) return true;
  if ((h0 & 0xffc0) === 0xfe80) return true;
  if ((h0 & 0xffc0) === 0xfec0) return true;
  if ((h0 & 0xff00) === 0xff00) return true;

  return false;
}

const SENSITIVE_REDIRECT_HEADERS = new Set(["authorization", "proxy-authorization", "cookie"]);

export async function readResponseBytesLimited(
  res: Response,
  maxBytes = 10 * 1024 * 1024,
): Promise<Uint8Array | null> {
  const contentLength = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength <= maxBytes ? buf : null;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
  } catch {
    return null;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

export function isBlockedRemoteHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (!host) return true;
  if (host.includes(":")) {
    return isBlockedIpv6(host);
  }
  if (
    !host.includes(".") ||
    BLOCKED_EXACT_HOSTNAMES.has(host) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
    isBlockedIpv4(host)
  ) {
    return true;
  }
  return false;
}

export async function safeFetchRemoteBytes(
  rawUrl: string,
  opts: {
    maxBytes?: number;
    timeoutMs?: number;
    accept?: string;
    headers?: Record<string, string>;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const fetchFn = opts.fetchImpl ?? fetch;
  let currentUrl = rawUrl;
  let currentHeaders: Record<string, string> = {
    ...(opts.headers ?? {}),
    ...(opts.accept ? { Accept: opts.accept } : {}),
  };

  for (let redirects = 0; redirects < 4; redirects++) {
    const parsed = new URL(currentUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Disallowed protocol: ${parsed.protocol}`);
    }
    if (parsed.username || parsed.password) {
      throw new Error("Remote URL must not contain credentials");
    }
    if (isBlockedRemoteHost(parsed.hostname)) {
      throw new Error(`Blocked remote host: ${parsed.hostname}`);
    }
    const res = await fetchFn(parsed.toString(), {
      method: "GET",
      redirect: "manual",
      ...(Object.keys(currentHeaders).length > 0 ? { headers: currentHeaders } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!location) {
        throw new Error(`Redirect (${res.status}) missing location header`);
      }
      const nextParsed = new URL(location, parsed);
      if (nextParsed.origin !== parsed.origin) {
        const filtered: Record<string, string> = {};
        for (const [k, v] of Object.entries(currentHeaders)) {
          if (!SENSITIVE_REDIRECT_HEADERS.has(k.toLowerCase())) {
            filtered[k] = v;
          }
        }
        currentHeaders = filtered;
      }
      currentUrl = nextParsed.toString();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Remote fetch failed (${res.status})`);
    }
    const bytes = await readResponseBytesLimited(res, maxBytes);
    if (!bytes) {
      throw new Error(`Remote payload exceeds ${maxBytes} bytes`);
    }
    return {
      bytes,
      contentType: res.headers.get("content-type") ?? "application/octet-stream",
    };
  }
  throw new Error("Too many redirects");
}

export function parsePagination(
  c: RouterContext<EnvSpec>,
  opts?: { defaultLimit?: number; maxLimit?: number; defaultOffset?: number },
): { limit: number; offset: number } {
  const defaultLimit = opts?.defaultLimit ?? 20;
  const maxLimit = opts?.maxLimit ?? 50;
  const defaultOffset = opts?.defaultOffset ?? 0;

  const rawLimit = Number.parseInt(c.req.query("limit") ?? "", 10);
  const rawOffset = Number.parseInt(c.req.query("offset") ?? "", 10);

  const limit = Math.min(
    maxLimit,
    Math.max(1, Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : defaultLimit),
  );
  const offset = Math.max(0, Number.isFinite(rawOffset) ? rawOffset : defaultOffset);
  return { limit, offset };
}

export function parseOptionalPagination(
  c: RouterContext<EnvSpec>,
  opts?: { defaultLimit?: number; maxLimit?: number; defaultOffset?: number },
): { limit: number; offset: number } | null {
  const rawLimit = c.req.query("limit");
  const rawOffset = c.req.query("offset");
  if (
    (rawLimit === undefined || rawLimit === "") &&
    (rawOffset === undefined || rawOffset === "")
  ) {
    return null;
  }
  return parsePagination(c, opts);
}

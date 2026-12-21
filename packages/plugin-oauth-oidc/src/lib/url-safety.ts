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
  "instance-data",
]);

function isPrivateIpv4Octets(a: number, b: number, c: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  // 192.88.99.0/24 (6to4 relay anycast, RFC 3068 / RFC 7526)
  if (a === 192 && b === 88 && c === 99) return true;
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

type Ipv6Hextets = [number, number, number, number, number, number, number, number];

function expandIpv6(rawHost: string): Ipv6Hextets | null {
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

  const groups =
    halves.length === 1
      ? parseHextetGroup(halves[0]!)
      : (() => {
          const left = parseHextetGroup(halves[0]!);
          const right = parseHextetGroup(halves[1]!);
          if (!left || !right) return null;
          const missing = 8 - left.length - right.length;
          if (missing < 1) return null;
          return [...left, ...new Array<number>(missing).fill(0), ...right];
        })();

  if (groups?.length !== 8) return null;
  return [
    groups[0]!,
    groups[1]!,
    groups[2]!,
    groups[3]!,
    groups[4]!,
    groups[5]!,
    groups[6]!,
    groups[7]!,
  ];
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

export function assertSafeHttpsUrl(raw: string, fieldName = "URL"): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${fieldName} must be a valid HTTPS URL`);
  }

  if (parsed.protocol !== "https:") {
    throw new Error(`${fieldName} must use https://`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${fieldName} must not contain credentials`);
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!hostname) {
    throw new Error(`${fieldName} must include a hostname`);
  }
  if (hostname.includes(":")) {
    if (isBlockedIpv6(hostname)) {
      throw new Error(`${fieldName} host "${hostname}" is not allowed`);
    }
    return parsed.toString();
  }
  if (
    !hostname.includes(".") ||
    BLOCKED_EXACT_HOSTNAMES.has(hostname) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix)) ||
    isBlockedIpv4(hostname)
  ) {
    throw new Error(`${fieldName} host "${hostname}" is not allowed`);
  }
  return parsed.toString();
}

export function isSafeHttpsUrl(raw: string): boolean {
  try {
    assertSafeHttpsUrl(raw);
    return true;
  } catch {
    return false;
  }
}

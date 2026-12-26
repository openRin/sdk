import type { BuildInfoDTO, ReleaseChannel, ReleaseChannelsDTO } from "@openrin/contracts";
import {
  isReleaseChannel,
  normalizeRinVersionSpec,
  readResponseTextWithCap,
} from "./github-app-api.ts";

const TTL_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 10_000;
const MAX_CACHE_ENTRIES = 16;
const MAX_NPM_DIST_TAGS_BYTES = 64 * 1024;
const DEFAULT_PKG = "@openrin/cli";

export interface FetchDistTagsResult {
  channels: Partial<Record<ReleaseChannel, string>>;
  checkedAt: string;
  fetchError: string | null;
}

const cache = new Map<
  string,
  { channels: Partial<Record<ReleaseChannel, string>>; checkedAt: string; expiresAt: number }
>();

export const clearNpmDistTagsCache = () => cache.clear();

export function mapNpmDistTags(
  raw: Record<string, unknown>,
): Partial<Record<ReleaseChannel, string>> {
  const pick = (k: string) => (typeof raw[k] === "string" ? raw[k].trim() || undefined : undefined);
  const channels: Partial<Record<ReleaseChannel, string>> = {};
  const release = pick("release") ?? pick("latest");
  if (release) channels.release = release;
  for (const ch of ["rc", "alpha", "nightly"] as const) {
    const v = pick(ch);
    if (v) channels[ch] = v;
  }
  return channels;
}

export async function fetchNpmDistTags(
  pkg: string,
  options?: { refresh?: boolean; fetchImpl?: typeof fetch; now?: number },
): Promise<FetchDistTagsResult> {
  const now = options?.now ?? Date.now();
  const cached = cache.get(pkg);
  if (!options?.refresh && cached && cached.expiresAt > now) {
    return { channels: cached.channels, checkedAt: cached.checkedAt, fetchError: null };
  }
  const checkedAt = new Date(now).toISOString();
  const fail = (fetchError: string) => ({
    channels: cached?.channels ?? {},
    checkedAt,
    fetchError,
  });
  try {
    const url = `https://registry.npmjs.org/-/package/${encodeURIComponent(pkg)}/dist-tags`;
    const res = await (options?.fetchImpl ?? fetch)(url, {
      headers: { Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      return fail(`npm registry redirect rejected (HTTP ${res.status})`);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return fail(`npm registry returned HTTP ${res.status}`);
    }
    const text = await readResponseTextWithCap(
      res,
      MAX_NPM_DIST_TAGS_BYTES,
      "npm dist-tags response",
    );
    const channels = mapNpmDistTags(JSON.parse(text) as Record<string, unknown>);
    if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(pkg)) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(pkg, { channels, checkedAt, expiresAt: now + TTL_MS });
    return { channels, checkedAt, fetchError: null };
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Failed to fetch npm dist-tags");
  }
}

export function buildReleaseChannelsDto(input: {
  buildInfo?: BuildInfoDTO;
  configuredVersion: string | null;
  channels: Partial<Record<ReleaseChannel, string>>;
  checkedAt: string;
  fetchError?: string | null;
}): ReleaseChannelsDTO {
  const bi = input.buildInfo;
  const currentVersion = bi?.appVersion || bi?.sdkVersion || "";
  const configured = input.configuredVersion
    ? normalizeRinVersionSpec(input.configuredVersion)
    : null;
  const fallback = bi?.releaseChannel ? normalizeRinVersionSpec(bi.releaseChannel) : null;
  const effective = configured ?? fallback ?? "release";
  const isSourceChannel = effective === "dev";
  const targetVersion = isSourceChannel
    ? null
    : isReleaseChannel(effective)
      ? (input.channels[effective] ?? null)
      : effective;
  return {
    currentVersion,
    sdkVersion: bi?.sdkVersion || "",
    releasePackage: bi?.releasePackage || DEFAULT_PKG,
    configuredVersion: configured,
    mode: configured && !isReleaseChannel(configured) ? "pinned" : "channel",
    channels: input.channels,
    targetVersion,
    updateAvailable: Boolean(
      !isSourceChannel && targetVersion && currentVersion && targetVersion !== currentVersion,
    ),
    checkedAt: input.checkedAt,
    ...(input.fetchError ? { fetchError: input.fetchError } : {}),
  };
}

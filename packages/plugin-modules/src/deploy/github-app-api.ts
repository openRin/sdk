import {
  type PluginDeployRepoOptionDTO,
  RELEASE_CHANNELS,
  type ReleaseChannel,
} from "@openrin/contracts";
import { AppError } from "@openrin/server/errors";
import { normalizePluginRepoSpec, signGitHubAppJwt } from "./github-app-auth.ts";

const GITHUB_API_BASE = "https://api.github.com";
const MAX_GITHUB_API_RESPONSE_BYTES = 2 * 1024 * 1024;
const RELEASE_CHANNEL_SET = new Set<string>(RELEASE_CHANNELS);
const STRICT_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export async function readResponseTextWithCap(
  res: Response,
  maxBytes: number,
  label = "Response",
): Promise<string> {
  const contentLengthHeader = res.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`${label} exceeds maximum size (${maxBytes} bytes)`);
    }
  }

  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`${label} exceeds maximum size (${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function ghRequest<T>(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    fetchImpl?: typeof fetch;
    allowStatuses?: number[];
  },
): Promise<{ status: number; data: T }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "rin-plugin-deploy",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetchImpl(`${GITHUB_API_BASE}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });

  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    throw new AppError("INTERNAL_ERROR", 502, "plugins.githubApiError", {
      params: { status: res.status },
    });
  }
  if (res.status === 204 || res.status === 404 || options.allowStatuses?.includes(res.status)) {
    await res.body?.cancel().catch(() => {});
    return { status: res.status, data: undefined as T };
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new AppError("INTERNAL_ERROR", 502, "plugins.githubApiError", {
      params: { status: res.status },
    });
  }
  let text: string;
  try {
    text = await readResponseTextWithCap(res, MAX_GITHUB_API_RESPONSE_BYTES, "GitHub API response");
  } catch {
    throw new AppError("INTERNAL_ERROR", 502, "plugins.githubApiError", {
      params: { status: res.status },
    });
  }
  return { status: res.status, data: (text ? JSON.parse(text) : undefined) as T };
}

export interface ManifestConversionResult {
  id: number;
  slug: string;
  name: string;
  htmlUrl: string;
  pem: string;
}

export async function exchangeGitHubAppManifestCode(
  code: string,
  fetchImpl?: typeof fetch,
): Promise<ManifestConversionResult> {
  const res = await ghRequest<{
    id?: number;
    slug?: string;
    name?: string;
    html_url?: string;
    pem?: string;
  }>(`/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: "POST",
    fetchImpl,
  });

  if (!res.data?.id || !res.data?.slug || !res.data?.pem) {
    throw new AppError("INTERNAL_ERROR", 502, "plugins.manifestExchangeFailed");
  }

  return {
    id: res.data.id,
    slug: res.data.slug,
    name: res.data.name || res.data.slug,
    htmlUrl: res.data.html_url || `https://github.com/apps/${res.data.slug}`,
    pem: res.data.pem,
  };
}

export async function createInstallationAccessToken(
  appId: number,
  privateKeyPem: string,
  installationId: number,
  fetchImpl?: typeof fetch,
): Promise<string> {
  const jwt = await signGitHubAppJwt(appId, privateKeyPem);
  const res = await ghRequest<{ token: string }>(
    `/app/installations/${installationId}/access_tokens`,
    { method: "POST", token: jwt, fetchImpl },
  );
  if (!res.data?.token) {
    throw new AppError("INTERNAL_ERROR", 502, "plugins.githubApiError", {
      params: { status: 502 },
    });
  }
  return res.data.token;
}

export async function listAppInstallations(
  appId: number,
  privateKeyPem: string,
  fetchImpl?: typeof fetch,
): Promise<Array<{ id: number; accountLogin: string; accountAvatarUrl?: string }>> {
  const jwt = await signGitHubAppJwt(appId, privateKeyPem);
  const res = await ghRequest<
    Array<{ id: number; account?: { login?: string; avatar_url?: string } }>
  >("/app/installations?per_page=20", { token: jwt, fetchImpl });
  return (res.data ?? []).map((item) => ({
    id: item.id,
    accountLogin: item.account?.login ?? "unknown",
    accountAvatarUrl: item.account?.avatar_url,
  }));
}

export async function listInstallationRepositories(
  token: string,
  fetchImpl?: typeof fetch,
): Promise<PluginDeployRepoOptionDTO[]> {
  const res = await ghRequest<{
    repositories?: Array<{ full_name: string; default_branch?: string }>;
  }>("/installation/repositories?per_page=100", { token, fetchImpl });
  return (res.data?.repositories ?? []).map((repo) => ({
    fullName: repo.full_name,
    defaultBranch: repo.default_branch || "main",
  }));
}

export function parseRinPluginsVariableValue(raw: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmedLine = line.trim();
    if (!trimmedLine || trimmedLine.startsWith("#")) continue;
    for (const token of trimmedLine.split(/[,;\s]+/)) {
      const cleaned = token.trim();
      if (!cleaned) continue;
      const spec = normalizePluginRepoSpec(cleaned) ?? cleaned;
      if (!seen.has(spec)) {
        seen.add(spec);
        out.push(spec);
      }
    }
  }
  return out;
}

export function isReleaseChannel(value: string): value is ReleaseChannel {
  return RELEASE_CHANNEL_SET.has(value);
}

export function normalizeRinVersionSpec(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 80 || /\s/.test(trimmed)) return null;
  const lower = trimmed.toLowerCase();
  // Legacy `rc` and `alpha` channels are merged into `release` (and kept monotonically synced on npm).
  if (lower === "alpha" || lower === "rc") return "release";
  if (RELEASE_CHANNEL_SET.has(lower)) return lower;
  const withoutV = trimmed.startsWith("v") || trimmed.startsWith("V") ? trimmed.slice(1) : trimmed;
  if (STRICT_SEMVER_RE.test(withoutV)) return withoutV;
  return null;
}

export async function getRepoVariable(
  token: string,
  repoFullName: string,
  name: string,
  fetchImpl?: typeof fetch,
): Promise<string | null> {
  const res = await ghRequest<{ value?: string }>(
    `/repos/${repoFullName}/actions/variables/${encodeURIComponent(name)}`,
    { token, fetchImpl, allowStatuses: [404] },
  );
  if (res.status === 404 || typeof res.data?.value !== "string") return null;
  return res.data.value;
}

export async function upsertRepoVariable(
  token: string,
  repoFullName: string,
  name: string,
  value: string,
  fetchImpl?: typeof fetch,
): Promise<void> {
  const varPath = `/repos/${repoFullName}/actions/variables/${encodeURIComponent(name)}`;
  const patched = await ghRequest(varPath, {
    method: "PATCH",
    token,
    body: { name, value },
    fetchImpl,
  });
  if (patched.status === 404) {
    await ghRequest(`/repos/${repoFullName}/actions/variables`, {
      method: "POST",
      token,
      body: { name, value },
      fetchImpl,
    });
  }
}

export async function deleteRepoVariable(
  token: string,
  repoFullName: string,
  name: string,
  fetchImpl?: typeof fetch,
): Promise<void> {
  await ghRequest(`/repos/${repoFullName}/actions/variables/${encodeURIComponent(name)}`, {
    method: "DELETE",
    token,
    fetchImpl,
  });
}

export async function getRinPluginsVariable(
  token: string,
  repoFullName: string,
  fetchImpl?: typeof fetch,
): Promise<string[]> {
  const raw = await getRepoVariable(token, repoFullName, "RIN_PLUGINS", fetchImpl);
  if (!raw) return [];
  return parseRinPluginsVariableValue(raw);
}

export async function syncRinPluginsVariable(
  token: string,
  repoFullName: string,
  plugins: readonly string[],
  fetchImpl?: typeof fetch,
): Promise<void> {
  if (plugins.length === 0) {
    await deleteRepoVariable(token, repoFullName, "RIN_PLUGINS", fetchImpl);
    return;
  }
  await upsertRepoVariable(token, repoFullName, "RIN_PLUGINS", plugins.join("\n"), fetchImpl);
}

export async function getRinVersionVariable(
  token: string,
  repoFullName: string,
  fetchImpl?: typeof fetch,
): Promise<string | null> {
  const raw = await getRepoVariable(token, repoFullName, "RIN_VERSION", fetchImpl);
  const trimmed = raw?.trim();
  return trimmed ? trimmed : null;
}

export async function syncRinVersionVariable(
  token: string,
  repoFullName: string,
  version: string | null,
  fetchImpl?: typeof fetch,
): Promise<void> {
  const trimmed = version?.trim();
  if (!trimmed) {
    await deleteRepoVariable(token, repoFullName, "RIN_VERSION", fetchImpl);
    return;
  }
  await upsertRepoVariable(token, repoFullName, "RIN_VERSION", trimmed, fetchImpl);
}

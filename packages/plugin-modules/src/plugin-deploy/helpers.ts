import { RELEASE_CHANNELS, type ReleaseChannel } from "@openrin/contracts";

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export const RELEASE_CHANNEL_KEYS = {
  release: ["adminPlugins.channelRelease", "adminPlugins.channelHintRelease"],
  rc: ["adminPlugins.channelRc", "adminPlugins.channelHintRc"],
  alpha: ["adminPlugins.channelAlpha", "adminPlugins.channelHintAlpha"],
  nightly: ["adminPlugins.channelNightly", "adminPlugins.channelHintNightly"],
  dev: ["adminPlugins.channelDev", "adminPlugins.channelHintDev"],
} as const satisfies Record<ReleaseChannel, readonly [string, string]>;

export function isReleaseChannelValue(value: string): value is ReleaseChannel {
  return (RELEASE_CHANNELS as readonly string[]).includes(value);
}

export function normalizePinnedSemver(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const cleaned = trimmed.replace(/^v/i, "");
  return SEMVER_RE.test(cleaned) ? cleaned : null;
}

export function resolveChannelPreview(input: {
  mode: "channel" | "pinned";
  selectedChannel: ReleaseChannel;
  pinnedVersion: string | null;
  currentVersion: string;
  channels: Partial<Record<ReleaseChannel, string>>;
  fetchError?: string | null;
}): {
  targetVersion: string | null;
  updateAvailable: boolean;
  upToDate: boolean;
  isSourceChannel: boolean;
  effectiveSpec: string;
} {
  const isSourceChannel = input.mode === "channel" && input.selectedChannel === "dev";
  const targetVersion = isSourceChannel
    ? null
    : input.mode === "channel"
      ? (input.channels[input.selectedChannel] ?? null)
      : input.pinnedVersion || null;
  const effectiveSpec =
    input.mode === "channel" ? input.selectedChannel : input.pinnedVersion || input.selectedChannel;
  const updateAvailable = Boolean(
    !isSourceChannel &&
      input.currentVersion &&
      targetVersion &&
      targetVersion !== input.currentVersion,
  );
  const upToDate = Boolean(
    !isSourceChannel &&
      input.currentVersion &&
      targetVersion &&
      targetVersion === input.currentVersion &&
      !input.fetchError,
  );
  return { targetVersion, updateAvailable, upToDate, isSourceChannel, effectiveSpec };
}

export function isBuiltinPluginSpec(spec: string): boolean {
  return spec.trim().toLowerCase().startsWith("builtin:");
}

export function splitRepoSpec(spec: string): { repo: string; ref: string | null } {
  if (isBuiltinPluginSpec(spec)) {
    return { repo: spec.trim(), ref: null };
  }
  const idx = spec.indexOf("#");
  if (idx === -1) return { repo: spec, ref: null };
  return { repo: spec.slice(0, idx), ref: spec.slice(idx + 1) || null };
}

export function buildRepoGitHubUrl(spec: string): string {
  if (isBuiltinPluginSpec(spec)) return "https://github.com/openRin/Rin";
  const { repo, ref } = splitRepoSpec(spec);
  const parts = repo.split("/").filter(Boolean);
  const owner = parts[0] ?? "";
  const name = parts[1] ?? "";
  const subpath = parts.slice(2).join("/");
  if (!owner || !name) return "https://github.com";
  const base = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  if (!ref && !subpath) return base;
  const branch = encodeURIComponent(ref || "HEAD");
  return subpath ? `${base}/tree/${branch}/${subpath}` : `${base}/tree/${branch}`;
}

export type ModulesTab = "builtin" | "community" | "deploy";

function firstQueryValue(value: unknown): string | undefined {
  if (Array.isArray(value)) return typeof value[0] === "string" ? value[0] : undefined;
  return typeof value === "string" ? value : undefined;
}

export function isGhAppCallbackValue(value: string | undefined): value is "created" | "installed" {
  return value === "created" || value === "installed";
}

export function resolveModulesRouteState(
  path: string,
  query: Record<string, unknown>,
): {
  tab: ModulesTab;
  shouldCanonicalize: boolean;
  canonicalQuery: Record<string, string | undefined>;
} {
  const ghApp = firstQueryValue(query.gh_app);
  const tabParam = firstQueryValue(query.tab);
  const manage = firstQueryValue(query.manage);
  const deploy = firstQueryValue(query.deploy);
  const isLegacyPath = path === "/modules/deploy" || path.endsWith("/modules/deploy");
  const hasCallback = isGhAppCallbackValue(ghApp);
  const isLegacyDeployQuery = manage === "1" || deploy === "1";

  if (isLegacyPath || isLegacyDeployQuery || hasCallback || tabParam === "deploy") {
    const shouldCanonicalize =
      isLegacyPath || isLegacyDeployQuery || (hasCallback && tabParam !== "deploy");
    return {
      tab: "deploy",
      shouldCanonicalize,
      canonicalQuery: {
        tab: "deploy",
        ...(hasCallback ? { gh_app: ghApp } : {}),
      },
    };
  }

  if (tabParam === "community") {
    return { tab: "community", shouldCanonicalize: false, canonicalQuery: { tab: "community" } };
  }

  return { tab: "builtin", shouldCanonicalize: false, canonicalQuery: {} };
}

export function submitManifestForm(actionUrl: string, manifestJson: string): void {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = actionUrl;
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = "manifest";
  input.value = manifestJson;
  form.appendChild(input);
  document.body.appendChild(form);
  form.submit();
}

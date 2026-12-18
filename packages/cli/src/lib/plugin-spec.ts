import { PLUGIN_ID_REGEX } from "@openrin/contracts";

export type PluginSpec =
  | {
      kind: "github";
      raw: string;
      owner: string;
      repo: string;
      ref: string;
      subpath?: string;
    }
  | {
      kind: "local";
      raw: string;
      path: string;
    }
  | {
      kind: "workspace";
      raw: string;
      path: string;
    }
  | {
      kind: "npm";
      raw: string;
      packageName: string;
    };

export interface PluginStylesConfig {
  themes: Record<string, string>;
  modules: Record<string, string>;
}

const GITHUB_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const NPM_PACKAGE_RE = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)[a-z0-9-~][a-z0-9-._~]*$/;

function validateGitHubSegment(value: string, label: string, raw: string): string {
  if (!value || value === "." || value === ".." || !GITHUB_SEGMENT_RE.test(value)) {
    throw new Error(`Invalid GitHub ${label} in plugin spec: "${raw}"`);
  }
  return value;
}

function normalizeSubpath(rawSubpath: string, raw: string): string | undefined {
  const cleaned = rawSubpath.replace(/^\/+|\/+$/g, "");
  if (!cleaned) return undefined;
  const parts = cleaned.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) {
    throw new Error(`Invalid subpath in plugin spec: "${raw}"`);
  }
  return cleaned;
}

export function parsePluginSpec(token: string): PluginSpec {
  const raw = token.trim();
  if (!raw) {
    throw new Error("Empty plugin spec");
  }

  if (NPM_PACKAGE_RE.test(raw)) {
    return { kind: "npm", raw, packageName: raw };
  }

  if (raw.startsWith("builtin:")) {
    const id = raw.slice("builtin:".length).trim();
    if (!id || !PLUGIN_ID_REGEX.test(id)) {
      throw new Error(`Invalid built-in plugin id in spec: "${raw}"`);
    }
    return { kind: "workspace", raw, path: `plugins/${id}` };
  }

  if (raw.startsWith("plugins/")) {
    const id = raw.slice("plugins/".length).trim();
    if (!id || !PLUGIN_ID_REGEX.test(id)) {
      throw new Error(`Invalid workspace plugin path in spec: "${raw}"`);
    }
    return { kind: "workspace", raw, path: raw };
  }

  if (raw.startsWith("local:") || raw.startsWith("file:")) {
    const path = raw.slice(raw.indexOf(":") + 1).trim();
    if (!path) {
      throw new Error(`Missing local path in plugin spec: "${raw}"`);
    }
    return { kind: "local", raw, path };
  }

  let normalized = raw;
  if (normalized.startsWith("https://github.com/")) {
    normalized = normalized.slice("https://github.com/".length);
  } else if (normalized.startsWith("http://github.com/")) {
    normalized = normalized.slice("http://github.com/".length);
  } else if (normalized.includes("://")) {
    throw new Error(`Only GitHub URLs or local: paths are supported: "${raw}"`);
  }

  let ref = "HEAD";
  const hashIdx = normalized.indexOf("#");
  if (hashIdx !== -1) {
    ref = normalized.slice(hashIdx + 1).trim() || "HEAD";
    normalized = normalized.slice(0, hashIdx);
  } else {
    const atIdx = normalized.indexOf("@");
    if (atIdx !== -1) {
      ref = normalized.slice(atIdx + 1).trim() || "HEAD";
      normalized = normalized.slice(0, atIdx);
    }
  }

  const parts = normalized.split("/").filter(Boolean);
  if (parts.length < 2) {
    throw new Error(`Invalid plugin spec "${raw}": expected owner/repo or @scope/pkg`);
  }

  const owner = validateGitHubSegment(parts[0]!, "owner", raw);
  const rawRepo = parts[1]!.replace(/\.git$/, "");
  const repo = validateGitHubSegment(rawRepo, "repo", raw);

  let subpath: string | undefined;
  if (parts.length > 2) {
    if (parts[2] === "tree" && parts.length >= 5) {
      ref = parts[3]!.trim() || ref;
      subpath = normalizeSubpath(parts.slice(4).join("/"), raw);
    } else if (parts[2] === "commit" && parts.length >= 4) {
      ref = parts[3]!.trim() || ref;
      subpath = parts.length > 4 ? normalizeSubpath(parts.slice(4).join("/"), raw) : undefined;
    } else {
      subpath = normalizeSubpath(parts.slice(2).join("/"), raw);
    }
  }

  return { kind: "github", raw, owner, repo, ref, subpath };
}

export function parsePluginsEnv(rawEnv: string | undefined): PluginSpec[] {
  if (!rawEnv?.trim()) return [];
  const tokens = rawEnv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .flatMap((line) => line.split(/[,;\s]+/))
    .map((item) => item.trim())
    .filter(Boolean);
  return tokens.map(parsePluginSpec);
}

export function parseBuiltinPluginsEnv(
  rawEnv: string | undefined,
  defaultList: readonly string[],
): string[] {
  if (rawEnv === undefined) return [...defaultList];
  const trimmed = rawEnv.trim();
  if (!trimmed) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of trimmed.split(/[\n,]/)) {
    const id = token.replace(/#.*$/, "").trim();
    if (!id) continue;
    if (!PLUGIN_ID_REGEX.test(id)) {
      throw new Error(`Invalid built-in plugin id in RIN_BUILTIN_PLUGINS: "${id}"`);
    }
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function parseForcePluginsEnv(rawEnv: string | undefined): string[] {
  if (!rawEnv?.trim()) return [];
  const out: string[] = [];
  for (const token of rawEnv.split(/[\n,]/)) {
    const id = token.replace(/#.*$/, "").trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

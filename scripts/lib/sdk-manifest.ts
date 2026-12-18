import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const SDK_PACKAGE_DIRS = [
  "contracts",
  "jsx",
  "db",
  "plugin-kernel",
  "edge-core",
  "i18n",
  "markdown",
  "ui",
  "theme-sdk",
  "core",
  "server",
  "admin-runtime",
  "admin-ui",
  "admin-app",
  "web-host",
  "plugin-admin-console",
  "plugin-auth",
  "plugin-oauth-github",
  "plugin-turnstile",
  "plugin-renderer-jsx",
  "plugin-themes",
  "plugin-notifications",
  "plugin-modules",
  "plugin-mcp",
  "cli",
] as const;
export type SdkPackageDir = (typeof SDK_PACKAGE_DIRS)[number];

export type PublishExportTarget = string | { types: string; default: string };

export interface SourcePackageJson {
  name: string;
  version: string;
  description?: string;
  sideEffects?: boolean | string[];
  type?: string;
  license?: string;
  repository?: unknown;
  homepage?: string;
  bugs?: unknown;
  keywords?: string[];
  main?: string;
  exports?: Record<string, string>;
  bin?: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, unknown>;
}

export interface PublishPackageJson {
  name: string;
  version: string;
  description?: string;
  sideEffects?: boolean | string[];
  type: string;
  license: string;
  repository?: unknown;
  homepage?: string;
  bugs?: unknown;
  keywords?: string[];
  main: string;
  types: string;
  exports: Record<string, PublishExportTarget>;
  bin?: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, unknown>;
  publishConfig: { access: "public" };
}

export function rewriteExportTarget(srcTarget: string): PublishExportTarget {
  const clean = srcTarget.replace(/^\.\/src\//, "./");
  if (clean.endsWith(".ts") || clean.endsWith(".tsx")) {
    const stem = clean.replace(/\.(ts|tsx)$/, "");
    return {
      types: `${stem}.d.ts`,
      default: `${stem}.js`,
    };
  }
  return clean;
}

function rewriteBinMap(
  bin: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!bin || Object.keys(bin).length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(bin)) {
    out[k] = v.replace(/^\.\/src\//, "./").replace(/\.(ts|tsx)$/, ".js");
  }
  return out;
}

export function rewriteDependencies(
  deps: Record<string, string> | undefined,
  workspaceVersions: Record<string, string>,
): Record<string, string> | undefined {
  if (!deps || Object.keys(deps).length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const [name, spec] of Object.entries(deps)) {
    if (spec.startsWith("workspace:")) {
      const resolved = workspaceVersions[name];
      if (!resolved) {
        throw new Error(`Cannot resolve workspace dependency "${name}" (spec "${spec}")`);
      }
      out[name] = resolved;
    } else {
      out[name] = spec;
    }
  }
  return out;
}

export function buildPublishManifest(
  source: SourcePackageJson,
  workspaceVersions: Record<string, string>,
): PublishPackageJson {
  const exportsOut: Record<string, PublishExportTarget> = {};
  for (const [key, target] of Object.entries(source.exports ?? {})) {
    exportsOut[key] = rewriteExportTarget(target);
  }

  const rewrittenDeps = rewriteDependencies(source.dependencies, workspaceVersions);
  const rewrittenBin = rewriteBinMap(source.bin);

  return {
    name: source.name,
    version: source.version,
    ...(source.description ? { description: source.description } : {}),
    ...(source.sideEffects !== undefined ? { sideEffects: source.sideEffects } : {}),
    type: source.type ?? "module",
    license: source.license ?? "MIT",
    ...(source.repository ? { repository: source.repository } : {}),
    ...(source.homepage ? { homepage: source.homepage } : {}),
    ...(source.bugs ? { bugs: source.bugs } : {}),
    ...(source.keywords ? { keywords: source.keywords } : {}),
    main: rewriteExportTarget(source.main ?? "./src/index.ts") && "./index.js",
    types: "./index.d.ts",
    exports: exportsOut,
    ...(rewrittenBin ? { bin: rewrittenBin } : {}),
    ...(rewrittenDeps ? { dependencies: rewrittenDeps } : {}),
    ...(source.peerDependencies ? { peerDependencies: source.peerDependencies } : {}),
    ...(source.peerDependenciesMeta ? { peerDependenciesMeta: source.peerDependenciesMeta } : {}),
    publishConfig: { access: "public" },
  };
}

const DTS_REL_SPEC_RE =
  /(?:(?:from|import)\s*["'](\.[^"']+)["']|import\s*\(\s*["'](\.[^"']+)["']\s*\)|declare\s+module\s+["'](\.[^"']+)["']|\/\/\/\s*<reference\s+path=["'](\.[^"']+)["'])/g;

function isDtsFile(name: string): boolean {
  return (
    name.endsWith(".d.ts") ||
    name.endsWith(".d.vue.ts") ||
    name.endsWith(".d.mts") ||
    name.endsWith(".d.cts")
  );
}

function resolveDtsCandidate(fromFile: string, spec: string): string | null {
  const base = resolve(dirname(fromFile), spec);
  const candidates = [
    base,
    base.replace(/\.vue\.js$/, ".d.vue.ts"),
    base.replace(/\.vue$/, ".d.vue.ts"),
    base.replace(/\.vue$/, ".vue.d.ts"),
    base.replace(/\.(?:m?js|tsx?)$/, ".d.ts"),
    base.replace(/\.mjs$/, ".d.mts"),
    base.replace(/\.cjs$/, ".d.cts"),
    `${base}.d.ts`,
    `${base}.d.vue.ts`,
    join(base, "index.d.ts"),
  ];
  for (const candidate of candidates) {
    if (isDtsFile(candidate) && existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function collectDtsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      files.push(...collectDtsFiles(full));
    } else if (isDtsFile(name)) {
      files.push(full);
    }
  }
  return files;
}

function removeEmptyDirs(dir: string, rootDir: string): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      removeEmptyDirs(full, rootDir);
    }
  }
  if (dir !== rootDir && readdirSync(dir).length === 0) {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function pruneUnreachableDts(distDir: string, publishPkg: PublishPackageJson): number {
  const roots = new Set<string>();
  for (const target of Object.values(publishPkg.exports ?? {})) {
    const rel = typeof target === "string" ? (isDtsFile(target) ? target : null) : target.types;
    if (rel) {
      const full = resolve(distDir, rel);
      if (existsSync(full) && statSync(full).isFile()) roots.add(full);
    }
  }
  if (publishPkg.types) {
    const full = resolve(distDir, publishPkg.types);
    if (existsSync(full) && statSync(full).isFile()) roots.add(full);
  }
  if (roots.size === 0) return 0;

  const reachable = new Set<string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const cur = queue.pop()!;
    if (reachable.has(cur)) continue;
    reachable.add(cur);
    const content = readFileSync(cur, "utf8");
    for (const match of content.matchAll(DTS_REL_SPEC_RE)) {
      const spec = match[1] ?? match[2] ?? match[3] ?? match[4];
      if (!spec) continue;
      const target = resolveDtsCandidate(cur, spec);
      if (target && !reachable.has(target)) {
        queue.push(target);
      }
    }
  }

  let removed = 0;
  for (const file of collectDtsFiles(distDir)) {
    if (!reachable.has(file)) {
      rmSync(file, { force: true });
      removed++;
    }
  }
  if (removed > 0) {
    removeEmptyDirs(distDir, distDir);
  }
  return removed;
}

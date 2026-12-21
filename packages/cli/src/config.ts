import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { HealthBindingKey } from "@openrin/contracts";

export interface RinAppConfig {
  /** Default plugin specs (e.g. "@openrin/plugin-auth", "plugins/entries"). */
  readonly plugins?: readonly string[];
  /** Plugin IDs forced enabled regardless of DB module state. */
  readonly lockedPlugins?: readonly string[];
  /** Explicit Cloudflare binding keys to expose in `/api/v1/health` `declaredBindings`. */
  readonly bindings?: readonly HealthBindingKey[];
  /** Title for the embedded Admin SPA HTML. */
  readonly adminTitle?: string;
  /** Build and serve the embedded Admin SPA. Defaults to auto-detection from bundled plugins declaring an `admin` entry. */
  readonly admin?: boolean;
  /** Extra CSS selector for island click-to-hydrate triggers (e.g. "[data-rin-new-comment]"). */
  readonly extraIslandTriggerSelector?: string;
  /** Enable prose enhancer (Shiki/KaTeX/Mermaid/lightbox). Auto-detected from bundled plugins when omitted. */
  readonly proseEnhancer?: boolean;
  /** Package name whose dependencies should also be searched when resolving npm plugins (e.g. "@openrin/preset-blog"). */
  readonly pluginResolveFrom?: string;
  /** Relative path or package specifier to a module exporting `{ hooks?, siteContextFetcher?, queryParamCacheRoutes? }`. */
  readonly workerHooksModule?: string;
  /** Relative path or package specifier to a module exporting `postDeploy(ctx)` for custom post-deploy steps (e.g. R2 mirror). */
  readonly postDeployHookModule?: string;
  /** Local Worker dev port (default 4321). */
  readonly devPort?: number;
  /** Local Admin Vite dev port (default 4322). */
  readonly adminDevPort?: number;
}

export function defineRinAppConfig(config: RinAppConfig): RinAppConfig {
  return config;
}

export async function loadRinAppConfig(root: string): Promise<RinAppConfig> {
  const configPath = resolve(root, "rin.config.ts");
  if (!existsSync(configPath)) {
    return {};
  }
  const mod = (await import(pathToFileURL(configPath).href)) as { default?: RinAppConfig };
  return mod.default ?? {};
}

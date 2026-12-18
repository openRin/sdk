import type {
  BuildInfoDTO,
  FeatureManifest,
  HealthBindingKey,
  PublicSiteConfig,
  ThemeMetadata,
} from "@openrin/contracts";
import { fetchSiteContextFast } from "@openrin/core";
import type { Kernel } from "@openrin/plugin-kernel";
import type {
  createApiApp,
  RegisteredServerPluginEntry,
  RinEnv,
  Router,
  ServerEnv,
} from "@openrin/server";
import type { RinTheme } from "@openrin/theme-sdk";
import type { WorkerRoute } from "./lib/router.ts";
import type { RegisteredSsrPluginEntry } from "./lib/ssr-kernel-types.ts";

export type ApiAotDispatch = NonNullable<Parameters<typeof createApiApp>[0]>["aotDispatch"];

export interface WorkerAfterApiMutationContext {
  request: Request;
  response: Response;
  env: RinEnv;
  pathname: string;
  method: string;
  origin: string;
  cacheScopeHeader: string | null;
  parsedBody: Record<string, unknown> | null;
}

export interface WorkerLifecycleHooks {
  onApiKernelInit?: (kernel: Kernel) => void;
  onAfterApiMutation?: (ctx: WorkerAfterApiMutationContext) => Promise<Response>;
  onQueueBatch?: (
    batch: MessageBatch<unknown>,
    env: RinEnv,
    ctx: ExecutionContext,
    runDefault: (
      messages: Message<unknown>[],
    ) => Promise<{ invalidated: boolean; cacheEpoch?: number }>,
  ) => Promise<void>;
  extraRoutes?: readonly WorkerRoute[];
  metaExtraRoutes?: readonly ((app: Router<ServerEnv>) => void)[];
}

export interface WorkerAppConfig {
  themes: readonly RinTheme[];
  themeMetadata: readonly ThemeMetadata[];
  serverPlugins: readonly RegisteredServerPluginEntry[];
  ssrPlugins: readonly RegisteredSsrPluginEntry[];
  featureManifests: readonly FeatureManifest[];
  forcedModuleIds: readonly string[];
  declaredBindings?: readonly HealthBindingKey[];
  buildInfo?: BuildInfoDTO;
  aotDispatch: ApiAotDispatch;
  siteContextFetcher?: (db: D1Database) => Promise<PublicSiteConfig>;
  queryParamCacheRoutes?: Readonly<Record<string, readonly string[]>>;
  hooks?: WorkerLifecycleHooks;
}

let activeConfig: WorkerAppConfig | null = null;

export function setWorkerAppConfig(config: WorkerAppConfig): void {
  activeConfig = config;
}

export function getWorkerAppConfig(): WorkerAppConfig {
  if (!activeConfig) {
    throw new Error("WorkerAppConfig not initialized. Call createWorkerHandler(config) first.");
  }
  return activeConfig;
}

export function loadActiveThemeFromConfig(activeThemeId?: string): RinTheme {
  const { themes } = getWorkerAppConfig();
  const matched = activeThemeId ? themes.find((t) => t.id === activeThemeId) : undefined;
  const resolved = matched ?? themes[0];
  if (!resolved) {
    throw new Error("No themes configured in WorkerAppConfig.");
  }
  return resolved;
}

export async function fetchSiteContextWithConfig(db: D1Database): Promise<PublicSiteConfig> {
  const fetcher = activeConfig?.siteContextFetcher ?? fetchSiteContextFast;
  return fetcher(db);
}

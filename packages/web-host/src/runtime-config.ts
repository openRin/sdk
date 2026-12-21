import type {
  BuildInfoDTO,
  FeatureManifest,
  HealthBindingKey,
  PublicSiteConfig,
  ThemeMetadata,
} from "@openrin/contracts";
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

export interface LazyThemeEntry {
  readonly id: string;
  readonly version?: string;
  readonly load: () => RinTheme | Promise<RinTheme>;
}

export type ThemeConfigEntry = RinTheme | LazyThemeEntry;

export function isLazyThemeEntry(entry: ThemeConfigEntry): entry is LazyThemeEntry {
  return typeof (entry as LazyThemeEntry).load === "function";
}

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

export interface WorkerNonMutatingRouteRule {
  /** Exact pathname (e.g. "/api/mcp") or prefix ending with "/" (e.g. "/api/v1/auth/"). */
  readonly path: string;
  /** Exact pathnames excluded from a prefix rule (e.g. ["/api/v1/auth/profile"]). */
  readonly exclude?: readonly string[];
  /** When true, only treat as non-mutating if response does not carry `X-Rin-Mutated: 1`. */
  readonly unlessMutatedHeader?: boolean;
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
    ) => Promise<{ invalidated: boolean; cacheEpoch?: number; cacheScopes?: string[] }>,
  ) => Promise<void>;
  /** Extra fast-path worker routes evaluated before the generic `/api` handler. */
  fastRoutes?: readonly WorkerRoute[];
  /** Additional non-mutating API write rules merged with the default rules. */
  nonMutatingApiRoutes?: readonly WorkerNonMutatingRouteRule[];
  /** Optional predicate overriding whether a successful non-GET API response skips cache invalidation. */
  shouldSkipApiInvalidation?: (ctx: {
    request: Request;
    response: Response;
    pathname: string;
    method: string;
  }) => boolean;
  extraRoutes?: readonly WorkerRoute[];
  metaExtraRoutes?: readonly ((app: Router<ServerEnv>) => void | Promise<void>)[];
}

export interface WorkerAppConfig {
  themes: readonly ThemeConfigEntry[];
  themeMetadata?: readonly ThemeMetadata[];
  loadThemeMetadata?: () => readonly ThemeMetadata[] | Promise<readonly ThemeMetadata[]>;
  serverPlugins: readonly RegisteredServerPluginEntry[];
  ssrPlugins: readonly RegisteredSsrPluginEntry[];
  featureManifests: readonly FeatureManifest[];
  loadFeatureManifests?: () => readonly FeatureManifest[] | Promise<readonly FeatureManifest[]>;
  forcedModuleIds: readonly string[];
  declaredBindings?: readonly HealthBindingKey[];
  buildInfo?: BuildInfoDTO;
  aotDispatch: ApiAotDispatch;
  /** Whether the embedded Admin SPA was built for this app (defaults to true). */
  hasAdmin?: boolean;
  siteContextFetcher?: (db: D1Database) => Promise<PublicSiteConfig>;
  queryParamCacheRoutes?: Readonly<Record<string, readonly string[]>>;
  hooks?: WorkerLifecycleHooks;
}

let activeConfig: WorkerAppConfig | null = null;
const loadedThemeCache = new WeakMap<WorkerAppConfig, Map<string, Promise<RinTheme>>>();
const loadedThemeMetaCache = new WeakMap<WorkerAppConfig, Promise<readonly ThemeMetadata[]>>();
const loadedManifestsCache = new WeakMap<WorkerAppConfig, Promise<readonly FeatureManifest[]>>();

export function setWorkerAppConfig(config: WorkerAppConfig): void {
  activeConfig = config;
}

export function getWorkerAppConfig(): WorkerAppConfig {
  if (!activeConfig) {
    throw new Error("WorkerAppConfig not initialized. Call createWorkerHandler(config) first.");
  }
  return activeConfig;
}

export async function loadActiveThemeFromConfig(activeThemeId?: string): Promise<RinTheme> {
  const config = getWorkerAppConfig();
  const matched = activeThemeId ? config.themes.find((t) => t.id === activeThemeId) : undefined;
  const resolved = matched ?? config.themes[0];
  if (!resolved) {
    throw new Error("No themes configured in WorkerAppConfig.");
  }
  if (!isLazyThemeEntry(resolved)) {
    return resolved;
  }
  let byId = loadedThemeCache.get(config);
  if (!byId) {
    byId = new Map<string, Promise<RinTheme>>();
    loadedThemeCache.set(config, byId);
  }
  const existing = byId.get(resolved.id);
  if (existing) {
    return existing;
  }
  const pending = Promise.resolve(resolved.load()).catch((err) => {
    byId.delete(resolved.id);
    throw err;
  });
  byId.set(resolved.id, pending);
  return pending;
}

export function loadThemeMetadataFromConfig(): Promise<readonly ThemeMetadata[]> {
  const config = getWorkerAppConfig();
  if (!config.loadThemeMetadata) {
    return Promise.resolve(config.themeMetadata ?? []);
  }
  const cached = loadedThemeMetaCache.get(config);
  if (cached) {
    return cached;
  }
  const pending = Promise.resolve(config.loadThemeMetadata()).catch((err) => {
    loadedThemeMetaCache.delete(config);
    throw err;
  });
  loadedThemeMetaCache.set(config, pending);
  return pending;
}

export function loadFeatureManifestsFromConfig(): Promise<readonly FeatureManifest[]> {
  const config = getWorkerAppConfig();
  if (!config.loadFeatureManifests) {
    return Promise.resolve(config.featureManifests);
  }
  const cached = loadedManifestsCache.get(config);
  if (cached) {
    return cached;
  }
  const pending = Promise.resolve(config.loadFeatureManifests()).catch((err) => {
    loadedManifestsCache.delete(config);
    throw err;
  });
  loadedManifestsCache.set(config, pending);
  return pending;
}

export async function fetchSiteContextWithConfig(db: D1Database): Promise<PublicSiteConfig> {
  if (activeConfig?.siteContextFetcher) {
    return activeConfig.siteContextFetcher(db);
  }
  const { fetchSiteContextFast } = await import("@openrin/core");
  return fetchSiteContextFast(db);
}

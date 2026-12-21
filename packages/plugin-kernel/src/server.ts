import type {
  BackgroundJobDTO,
  CacheNoticeDTO,
  Permission,
  RinD1Database,
  UserDTO,
} from "@openrin/contracts";
import type { PluginConfigSchema } from "./schema.ts";
import type { InjectSpec, PluginDefinition, PluginRuntimeContext } from "./types.ts";

export {
  definePluginConfigSchema,
  type PluginConfigField,
  type PluginConfigSchema,
  type StrictPluginConfigField,
  type StrictPluginConfigOption,
  type StrictPluginConfigSchema,
} from "./schema.ts";
export type { PluginRuntimeContext };

import type {
  AiService,
  AnalyticsService,
  AuthService,
  CacheService,
  CronService,
  DbService,
  EmailService,
  InternalFetchService,
  MarkdownService,
  McpService,
  NotifierService,
  PluginKvStore,
  PluginMigration,
  QueueService,
  RouterService,
  SearchService,
  SettingsService,
  StorageService,
  TurnstileService,
} from "./core/server-services.ts";

export * from "./core/server-services.ts";

export interface PreserveSecretEntry {
  key: string;
  value: unknown;
  secretField: string;
}

export type SettingsCacheScope = "full" | "none" | (string & {});

export interface SettingsBeforeSavePayload {
  sections: Record<string, Record<string, unknown>>;
  env: Record<string, unknown>;
  reqUrl: string;
  prevByKey: ReadonlyMap<string, string>;
}

export interface SettingsUpdatedPayload {
  readonly keys: readonly string[];
  readonly sections: readonly string[];
  readonly changedSections: Readonly<Record<string, Record<string, unknown>>>;
  readonly updates: readonly { key: string; value: unknown; isPublic: boolean }[];
  readonly preserveSecrets: readonly PreserveSecretEntry[];
  readonly prevByKey: ReadonlyMap<string, string>;
  readonly env: Record<string, unknown>;
  readonly db: unknown;
  readonly reqUrl: string;
  readonly cacheEpoch: number;
  readonly cacheScope: string;
  /** Mutable bag for plugins to attach optional side-effect metadata returned in the API response. */
  readonly responseMeta: Record<string, unknown>;
}

export type SectionCacheScopeDeclaration =
  | {
      /** Static cache invalidation scope when saving this section. */
      cacheScope: SettingsCacheScope;
      /** Shorthand for cache invalidation: `false` implies `"none"`, `true` implies `"full"`. */
      affectsPublicSite?: boolean;
      /** Optional per-section cache scope resolver given only the changed input fields. */
      resolveCacheScope?(changedInput: Record<string, unknown>): SettingsCacheScope;
    }
  | {
      cacheScope?: SettingsCacheScope;
      affectsPublicSite: boolean;
      resolveCacheScope?(changedInput: Record<string, unknown>): SettingsCacheScope;
    }
  | {
      cacheScope?: SettingsCacheScope;
      affectsPublicSite?: boolean;
      resolveCacheScope(changedInput: Record<string, unknown>): SettingsCacheScope;
    };

export type AdminSettingsSection = {
  id: string;
  read(ctx: {
    byKey: ReadonlyMap<string, string>;
    env: Record<string, unknown>;
  }): Record<string, unknown>;
  write(ctx: {
    input: Record<string, unknown>;
    env: Record<string, unknown>;
    reqUrl: string;
    updates: Array<{ key: string; value: unknown; isPublic: boolean }>;
    preserveSecrets: PreserveSecretEntry[];
    prevByKey?: ReadonlyMap<string, string>;
  }): void | Promise<void>;
  afterWrite?(ctx: { env: Record<string, unknown>; db: unknown }): void | Promise<void>;
} & SectionCacheScopeDeclaration;

declare module "./types.ts" {
  interface Services {
    db: DbService;
    settings: SettingsService;
    router: RouterService;
    cron: CronService;
    email: EmailService;
    queue: QueueService;
    markdown: MarkdownService;
    cache: CacheService;
    auth: AuthService;
    ai: AiService;
    storage: StorageService;
    notifier: NotifierService;
    search: SearchService;
    analytics: AnalyticsService;
    internalFetch: InternalFetchService;
    mcp: McpService;
    turnstile: TurnstileService;
  }

  interface Events {
    "auth:after-login": (payload: { userId: number; method: string }) => void | Promise<void>;
    "user:after-create": (payload: { userId: number; role: string }) => void | Promise<void>;
    "user:after-role-change": (payload: { userId: number; role: string }) => void | Promise<void>;
    "markdown:before-parse": (markdown: string) => string | Promise<string>;
    "markdown:after-render": (html: string, meta: { markdown: string }) => string | Promise<string>;
    "settings:before-save": (payload: SettingsBeforeSavePayload) =>
      | SettingsBeforeSavePayload
      | void
      // biome-ignore lint/suspicious/noConfusingVoidType: allow void-returning async mutating hooks
      | Promise<SettingsBeforeSavePayload | void>;
    "settings:updated": (payload: SettingsUpdatedPayload) => void | Promise<void>;
    "settings:after-update": (payload: { keys: readonly string[] }) => void | Promise<void>;
    "admin:settings-sections": (
      sections: AdminSettingsSection[],
    ) => AdminSettingsSection[] | Promise<AdminSettingsSection[]>;
    "admin:cache-notices": (payload: {
      readonly db: RinD1Database;
      readonly env: Record<string, unknown>;
      readonly user: UserDTO | null;
      readonly permissions: readonly Permission[];
      readonly origin: string;
      readonly notices: CacheNoticeDTO[];
    }) => void | Promise<void>;
    "tasks:run-now": (payload: {
      readonly db: RinD1Database;
      readonly env: Record<string, unknown>;
      readonly job: BackgroundJobDTO;
      readonly origin: string;
    }) => boolean | undefined | Promise<boolean | undefined>;
    "cache:invalidated": (payload: { epoch: number }) => void | Promise<void>;
    "plugin:activated": (payload: { pluginId: string }) => void | Promise<void>;
    "plugin:deactivated": (payload: { pluginId: string }) => void | Promise<void>;
    "embed:updated": (payload: {
      readonly type: string;
      readonly key: string;
    }) => void | Promise<void>;
  }
}

export interface ServerPluginDefinition<TConfig = Record<string, unknown>>
  extends PluginDefinition<TConfig> {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly version?: string;
  readonly defaultEnabled?: boolean;
  readonly inject?: InjectSpec;
  readonly configSchema?: PluginConfigSchema;
  readonly ownedTables?: readonly string[];
  readonly migrations?: readonly PluginMigration[];
  readonly onDeactivate?: (ctx: PluginRuntimeContext) => void | Promise<void>;
  readonly onUninstall?: (ctx: { db: RinD1Database; kv: PluginKvStore }) => void | Promise<void>;
}

export function defineServerPlugin<TConfig = Record<string, unknown>>(
  def: ServerPluginDefinition<TConfig>,
): ServerPluginDefinition<TConfig> {
  return def;
}

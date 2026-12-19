import type {
  LocalizedMetaMap,
  MiddlewareHandler,
  Permission,
  RinD1Database,
  Role,
  Router,
  SupportedLocale,
  UserDTO,
} from "@openrin/contracts";
import type { PluginConfigField, PluginConfigSchema } from "./schema.ts";
import type { Disposer, InjectSpec, PluginDefinition, PluginRuntimeContext } from "./types.ts";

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
} from "./core/server-services.ts";

export * from "./core/server-services.ts";

export interface PreserveSecretEntry {
  key: string;
  value: unknown;
  secretField: string;
}

export interface AdminSettingsSection {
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
}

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
  }

  interface Events {
    "auth:after-login": (payload: { userId: number; method: string }) => void | Promise<void>;
    "user:after-create": (payload: { userId: number; role: string }) => void | Promise<void>;
    "user:after-role-change": (payload: { userId: number; role: string }) => void | Promise<void>;
    "markdown:before-parse": (markdown: string) => string | Promise<string>;
    "markdown:after-render": (html: string, meta: { markdown: string }) => string | Promise<string>;
    "settings:after-update": (payload: { keys: readonly string[] }) => void | Promise<void>;
    "admin:settings-sections": (
      sections: AdminSettingsSection[],
    ) => AdminSettingsSection[] | Promise<AdminSettingsSection[]>;
    "cache:invalidated": (payload: { epoch: number }) => void | Promise<void>;
    "plugin:activated": (payload: { pluginId: string }) => void | Promise<void>;
    "plugin:deactivated": (payload: { pluginId: string }) => void | Promise<void>;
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

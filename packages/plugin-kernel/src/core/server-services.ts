import type {
  BackgroundJobDTO,
  LocalizedMetaMap,
  MiddlewareHandler,
  Permission,
  RinD1Database,
  Role,
  Router,
  SupportedLocale,
  UserDTO,
} from "@openrin/contracts";
import type { PluginConfigField, PluginConfigSchema } from "../schema.ts";
import type { Disposer, PluginRuntimeContext } from "../types.ts";

export * from "./auth-services.ts";
export type { PluginConfigField, PluginConfigSchema, PluginRuntimeContext };

export interface PluginMigration {
  readonly name: string;
  readonly sql: string;
  readonly ownedTables?: readonly string[];
}

export interface PluginKvStore {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<Array<{ key: string; value: unknown; updatedAt: string }>>;
}

export interface DbService {
  readonly raw: RinD1Database;
  kv(pluginId: string): PluginKvStore;
  tableName(pluginId: string, name: string): string;
}

export interface SettingsService {
  get<T = unknown>(key: string, fallback: T): Promise<T>;
  getPluginConfig<T = Record<string, unknown>>(pluginId: string): Promise<T>;
  bumpCacheEpoch(): Promise<number>;
}

export interface RouterService {
  route(prefix: string, sub: Router): Disposer;
  lazy(prefix: string, loader: () => Promise<Router>): Disposer;
  use(path: string, handler: MiddlewareHandler): Disposer;
}

export interface CronContext {
  readonly db: RinD1Database;
  readonly env: Record<string, unknown>;
  readonly controller: unknown;
  readonly execCtx: unknown;
}

export interface CronService {
  register(id: string, handler: (ctx: CronContext) => Promise<void>): Disposer;
}

export interface InboundEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
  forward(rcptTo: string, headers?: Headers): Promise<unknown>;
  reply?(message: unknown): Promise<unknown>;
}

export interface EmailHandlerContext {
  readonly db: RinD1Database;
  readonly env: Record<string, unknown>;
  readonly message: InboundEmailMessage;
  readonly execCtx: unknown;
}

export interface EmailService {
  register(id: string, handler: (ctx: EmailHandlerContext) => Promise<void> | void): Disposer;
}

export interface QueueTaskRegistrationMeta {
  readonly pluginId?: string;
  readonly title?: string;
  readonly permission?: Permission;
  readonly cacheScope?: string | ((data: Record<string, unknown>) => string | null | undefined);
  readonly retryable?: boolean;
  readonly silent?: boolean;
  readonly debounceSeconds?: number;
}

export interface QueueTaskJobAdvanceDetail {
  readonly error?: string;
  readonly item?: string;
  readonly metaPatch?: Record<string, unknown>;
  readonly cacheScope?: string | null;
}

export interface QueueTaskJobHandle {
  readonly id: string;
  readonly generation: number;
  isCancelled(): Promise<boolean>;
  advance(
    outcome: "completed" | "skipped" | "failed",
    detail?: QueueTaskJobAdvanceDetail,
  ): Promise<void>;
  setPhase(phase: string, metaPatch?: Record<string, unknown>): Promise<void>;
  setTotal(total: number): Promise<void>;
  complete(metaPatch?: Record<string, unknown>): Promise<void>;
  fail(error: string, metaPatch?: Record<string, unknown>): Promise<void>;
}

export interface StartBackgroundJobSpec {
  readonly id?: string;
  readonly type: string;
  readonly pluginId?: string;
  readonly title?: string;
  readonly permission?: Permission;
  readonly createdBy?: number | null;
  readonly dedupeKey?: string | null;
  readonly total?: number;
  readonly phase?: string;
  readonly retryable?: boolean;
  readonly retryPayload?: Record<string, unknown> | null;
  readonly meta?: Record<string, unknown>;
  readonly cacheScope?: string | null;
  readonly status?: "scheduled" | "queued" | "running";
  readonly runAfter?: string | null;
  readonly supersedeActive?: boolean;
}

export interface ScheduleDebouncedJobSpec {
  readonly type: string;
  readonly data: Record<string, unknown>;
  readonly dedupeKey: string;
  readonly delaySeconds: number;
  readonly pluginId?: string;
  readonly title?: string;
  readonly permission?: Permission;
  readonly createdBy?: number | null;
  readonly retryable?: boolean;
  readonly meta?: Record<string, unknown>;
  readonly cacheScope?: string | null;
  readonly mergeMeta?: (
    prev: Record<string, unknown>,
    next: Record<string, unknown>,
  ) => Record<string, unknown>;
}

export interface QueueEnqueueOptions {
  readonly delaySeconds?: number;
  readonly jobId?: string;
  readonly generation?: number;
  readonly managed?: boolean;
  readonly silent?: boolean;
}

export interface QueueTaskContext {
  readonly db: RinD1Database;
  readonly env: Record<string, unknown>;
  readonly attempts: number;
  readonly isFinalAttempt: boolean;
  readonly job?: QueueTaskJobHandle;
}

export interface QueueService {
  register(
    taskType: string,
    handler: (data: Record<string, unknown>, ctx: QueueTaskContext) => Promise<void>,
    meta?: QueueTaskRegistrationMeta,
  ): Disposer;
  enqueue(
    env: Record<string, unknown>,
    execCtx: unknown,
    task: { type: string; data: Record<string, unknown> },
    options?: QueueEnqueueOptions,
  ): Promise<"queue" | "async">;
  enqueueBatch(
    env: Record<string, unknown>,
    execCtx: unknown,
    tasks: readonly { type: string; data: Record<string, unknown> }[],
    options?: QueueEnqueueOptions,
  ): Promise<"queue" | "async">;
  startJob?(spec: StartBackgroundJobSpec): Promise<BackgroundJobDTO | null>;
  scheduleDebouncedJob?(
    env: Record<string, unknown>,
    spec: ScheduleDebouncedJobSpec,
  ): Promise<{ job: BackgroundJobDTO | null; enqueued: boolean }>;
  cancelJob?(jobId: string): Promise<BackgroundJobDTO | null>;
  getJob?(jobId: string): Promise<BackgroundJobDTO | null>;
  findActiveJobByDedupeKey?(dedupeKey: string): Promise<BackgroundJobDTO | null>;
}

export interface McpToolExecutionContext {
  readonly origin: string;
  readonly headers: Headers;
  readonly user: UserDTO | null;
  readonly authMode: "cookie" | "bearer" | "pat" | null;
  readonly sessionId: string | null;
  readonly db?: RinD1Database;
  readonly rawDb: RinD1Database;
  internalFetch(request: Request): Promise<Response>;
}

export interface McpToolResult {
  readonly data: unknown;
  readonly isError?: boolean;
  readonly mutated?: boolean;
  readonly cacheScope?: string;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly mutating: boolean;
  readonly anyPermissions?: readonly Permission[];
  execute(args: Record<string, unknown>, ctx: McpToolExecutionContext): Promise<McpToolResult>;
}

export interface McpApiToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string | ((args: Record<string, unknown>) => string);
  readonly mutating?: boolean;
  readonly anyPermissions?: readonly Permission[];
  readonly buildBody?: (args: Record<string, unknown>) => unknown;
}

export interface McpService {
  registerTool(def: McpToolDefinition): Disposer;
  registerApiTool(spec: McpApiToolSpec): Disposer;
  listTools(role: Role): McpToolDefinition[];
  executeTool(
    name: string,
    args: Record<string, unknown>,
    ctx: McpToolExecutionContext,
  ): Promise<McpToolResult | null>;
}

export interface MarkdownService {
  registerPreParser(fn: (markdown: string) => string): Disposer;
  registerPostRenderer(fn: (html: string, markdown: string) => string): Disposer;
  getHooks(): {
    beforeParse: Array<(markdown: string) => string>;
    afterRender: Array<(html: string, markdown: string) => string>;
  };
}

export interface TableProvenanceRule {
  /** Exact table name (lowercase). Mutually exclusive with `tablePrefix`. */
  table?: string;
  /** Table name prefix (lowercase). Mutually exclusive with `table`. */
  tablePrefix?: string;
  /** Skip read/write provenance and strip from `page_input_deps` (e.g. telemetry/stats tables). */
  ignore?: boolean;
  /** INSERT/DELETE/REPLACE marks `structuralTables` (triggers full discovery). */
  structural?: boolean;
  /** Exclude from `isPublicFallbackTag` when `page_input_deps` is empty. */
  privateFallback?: boolean;
  /** Fine-grained entity tracking columns (e.g. `["entry_id", "id"]`). */
  entityIdColumns?: readonly string[];
  /** Tag prefix for entity IDs (e.g. `"entry"` -> `entry:<id>`, `"comments:entry"` -> `comments:entry:<id>`). */
  entityTagPrefix?: string;
  /** Optional slug-lookup row ID extraction columns for reads (e.g. `["entry_id", "id"]`). */
  slugLookupRowIdColumns?: readonly string[];
  /** Fallback list tag when read/write does not narrow to a single entity (e.g. `"entries:list"`). */
  listTag?: string;
  /** UPDATE columns that trigger both `listTag` and `structuralTables`. */
  structuralColumns?: readonly string[];
  /** UPDATE columns that trigger `listTag` without full structural discovery. */
  listVisibleColumns?: readonly string[];
  /** UPDATE columns that are publicly visible (updates touching ONLY non-public columns are ignored). */
  publicColumns?: readonly string[];
  /** On INSERT/REPLACE, ignore writes if `insertRequireColumn` is present and not equal to `insertRequireValue`. */
  insertRequireColumn?: string;
  insertRequireValue?: string;
  /** Structural table tag emitted when `structural` triggers (defaults to table name). */
  structuralTag?: string;
}

export interface SettingProvenanceRule {
  key?: string;
  keyPrefix?: string;
  structural?: boolean;
  privateFallback?: boolean;
}

export interface CacheService {
  invalidateIsolate(): void;
  registerTableProvenance?(rule: TableProvenanceRule): () => void;
  registerSettingProvenance?(rule: SettingProvenanceRule): () => void;
}

export interface AiService {
  generateText(
    prompt: string,
    options?: { system?: string; maxTokens?: number },
  ): Promise<string | null>;
  isConfigured(): Promise<boolean>;
}

export interface StorageService {
  getPublicUrl(key: string): string;
  putObject(
    key: string,
    body: ArrayBuffer | Uint8Array | string,
    contentType: string,
  ): Promise<void>;
  deleteObject(key: string): Promise<void>;
}

export interface NotificationEventTemplate {
  readonly subject: string;
  readonly body: string;
}

export interface NotificationEventDefinition {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly i18n?: LocalizedMetaMap;
  readonly optInOnly?: boolean;
  readonly audience?: "admin" | "recipient";
  readonly variables?: readonly string[];
  readonly samplePayload?: Record<string, unknown>;
  readonly defaultTemplate?: NotificationEventTemplate;
  readonly defaultTemplates?: Readonly<Record<SupportedLocale, NotificationEventTemplate>>;
  readonly extractVars?: (
    payload: Record<string, unknown>,
    ctx: {
      readonly siteName: string;
      readonly siteOrigin: string;
      readonly locale?: SupportedLocale;
      readonly timezone?: string;
    },
  ) => Record<string, string>;
}

export interface NotificationSendContext {
  readonly event: string;
  readonly payload: Record<string, unknown>;
  readonly channelConfig: Record<string, unknown>;
  readonly rendered: {
    readonly subject: string;
    readonly html: string;
    readonly text: string;
    readonly jsonBody?: string;
  };
  readonly env: Record<string, unknown>;
  readonly db: RinD1Database;
  readonly siteName: string;
  readonly siteOrigin: string;
  readonly recipientOverride?: string;
  readonly idempotencyKey?: string;
}

export interface NotificationSendResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly error?: string;
}

export interface NotificationProviderDefinition {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly category: "email" | "webhook" | "chat" | "custom";
  readonly i18n?: LocalizedMetaMap;
  readonly supportsSubject?: boolean;
  readonly supportsHtml?: boolean;
  readonly configSchema: PluginConfigSchema;
  readonly getConfigSchema?: (env: Record<string, unknown>) => PluginConfigSchema;
  readonly getRuntimeStatus?: (
    env: Record<string, unknown>,
  ) => { available: boolean; detail?: string } | Promise<{ available: boolean; detail?: string }>;
  send(ctx: NotificationSendContext): Promise<NotificationSendResult>;
}

export type NotificationDispatchFn = (
  event: string,
  payload: Record<string, unknown>,
) => Promise<void>;

export interface NotifierService {
  notify(event: string, payload: Record<string, unknown>): Promise<void>;
  enqueue?(event: string, payload: Record<string, unknown>): Promise<void>;
  registerProvider?(provider: NotificationProviderDefinition): Disposer;
  registerEvent?(event: NotificationEventDefinition): Disposer;
  listProviders?(): readonly NotificationProviderDefinition[];
  listEvents?(): readonly NotificationEventDefinition[];
  setDispatcher?(dispatcher: NotificationDispatchFn): Disposer;
}

export interface SearchService {
  search(query: string, options?: { locale?: SupportedLocale; limit?: number }): Promise<unknown[]>;
  reindexAll?(): Promise<number>;
}

export type InternalFetchService = (
  request: Request,
  env: unknown,
  execCtx?: unknown,
) => Response | Promise<Response>;

export interface StoredTurnstilePublic {
  enabled: boolean;
  siteKey: string;
}

export interface TurnstileService {
  verify(
    db: RinD1Database,
    token: string | undefined,
    remoteIp: string | undefined,
    bypassForAdmin: boolean,
    fetchFn?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  ): Promise<void>;
  verifyWithConfig(
    pub: StoredTurnstilePublic,
    secret: string,
    token: string | undefined,
    remoteIp: string | undefined,
    fetchFn?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  ): Promise<void>;
}

export interface AnalyticsService {
  recordVisit(input: {
    resourceId?: number;
    path?: string;
    ip?: string;
    region?: string;
    meta?: Record<string, unknown>;
  }): Promise<void>;
}

import type { RinD1Database } from "@openrin/contracts";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import { createPluginKvStore, validatePluginTableName } from "@openrin/db";
import type {
  AiService,
  AuthService,
  CacheService,
  CronContext,
  CronService,
  DbService,
  EmailHandlerContext,
  EmailService,
  MarkdownService,
  NotificationDispatchFn,
  NotificationEventDefinition,
  NotificationProviderDefinition,
  NotifierService,
  QueueService,
  QueueTaskContext,
  QueueTaskRegistrationMeta,
  RouterService,
  SettingsService,
  StorageService,
} from "@openrin/plugin-kernel/server";
import { resolveR2Bucket, resolveTaskQueue } from "../bindings/cf-bindings.ts";
import type { RinEnv, ServerEnv } from "../env.ts";
import {
  registerSettingProvenance,
  registerTableProvenance,
} from "../infra/input-provenance-registry.ts";
import {
  DEFAULT_AI_CONFIG,
  DEFAULT_STORAGE_S3,
  type StoredAiConfig,
  type StoredStorageConfig,
} from "../infra/settings-store.ts";
import {
  cancelBackgroundJob,
  createBackgroundJob,
  findActiveJobByDedupeKey,
  getJobById,
  scheduleDebouncedBackgroundJob,
} from "../infra/task-manager.ts";
import { enqueueTask, enqueueTaskBatch } from "../infra/task-queue.ts";
import { encodeStorageKey } from "../storage/headers.ts";
import { createHostAuthService } from "./auth-service.ts";
import type { Router } from "./router.ts";

export interface HostServiceState {
  db: D1Database;
  env?: RinEnv;
  pluginConfigs: Record<string, Record<string, unknown>>;
  cronHandlers: Map<string, (ctx: CronContext) => Promise<void>>;
  emailHandlers: Map<string, (ctx: EmailHandlerContext) => Promise<void> | void>;
  queueHandlers: Map<
    string,
    (data: Record<string, unknown>, ctx: QueueTaskContext) => Promise<void>
  >;
  queueTaskMeta: Map<string, QueueTaskRegistrationMeta>;
  preParsers: Array<(md: string) => string>;
  postRenderers: Array<(html: string, md: string) => string>;
  bumpCacheEpoch: () => Promise<number>;
  invalidateIsolate: () => void;
}

export function createHostServices(
  app: Router<ServerEnv>,
  state: HostServiceState,
): {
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
} {
  const dbService: DbService = {
    get raw() {
      return state.db as unknown as RinD1Database;
    },
    kv: (pluginId: string) => createPluginKvStore(state.db, pluginId),
    tableName: (pluginId: string, name: string) => validatePluginTableName(pluginId, name),
  };

  const settingsService: SettingsService = {
    get: <T = unknown>(key: string, fallback: T) => readSetting<T>(state.db, key, fallback),
    getPluginConfig: async <T = Record<string, unknown>>(pluginId: string): Promise<T> =>
      (state.pluginConfigs[pluginId] ?? {}) as T,
    bumpCacheEpoch: () => state.bumpCacheEpoch(),
  };

  const routerService: RouterService = {
    route: (prefix, sub) => app.routeDisposable(prefix, sub as unknown as Router<ServerEnv>),
    lazy: (prefix, loader) =>
      app.lazyDisposable(prefix, loader as unknown as () => Promise<Router<ServerEnv>>),
    use: (path, handler) => app.useDisposable(path, handler),
  };

  const cronService: CronService = {
    register: (id, handler) => {
      state.cronHandlers.set(id, handler);
      return () => {
        if (state.cronHandlers.get(id) === handler) {
          state.cronHandlers.delete(id);
        }
      };
    },
  };

  const emailService: EmailService = {
    register: (id, handler) => {
      state.emailHandlers.set(id, handler);
      return () => {
        if (state.emailHandlers.get(id) === handler) {
          state.emailHandlers.delete(id);
        }
      };
    },
  };

  const queueService: QueueService = {
    register: (taskType, handler, meta) => {
      state.queueHandlers.set(taskType, handler);
      if (meta) {
        state.queueTaskMeta.set(taskType, meta);
      }
      return () => {
        if (state.queueHandlers.get(taskType) === handler) {
          state.queueHandlers.delete(taskType);
          if (meta && state.queueTaskMeta.get(taskType) === meta) {
            state.queueTaskMeta.delete(taskType);
          }
        }
      };
    },
    enqueue: async (env, _execCtx, task, options) => {
      const rinEnv = (env && Object.keys(env).length > 0 ? env : state.env) as unknown as RinEnv;
      const envelope = options?.jobId
        ? {
            id: options.jobId,
            ...(options.generation !== undefined ? { generation: options.generation } : {}),
            ...(options.managed !== undefined ? { managed: options.managed } : {}),
            ...(options.silent !== undefined ? { silent: options.silent } : {}),
          }
        : undefined;
      await enqueueTask(
        rinEnv,
        envelope ? { ...task, _job: envelope } : task,
        options?.delaySeconds !== undefined ? { delaySeconds: options.delaySeconds } : undefined,
      );
      return "queue";
    },
    enqueueBatch: async (env, _execCtx, tasks, options) => {
      const rinEnv = (env && Object.keys(env).length > 0 ? env : state.env) as unknown as RinEnv;
      const envelope = options?.jobId
        ? {
            id: options.jobId,
            ...(options.generation !== undefined ? { generation: options.generation } : {}),
            ...(options.managed !== undefined ? { managed: options.managed } : {}),
            ...(options.silent !== undefined ? { silent: options.silent } : {}),
          }
        : undefined;
      const wrapped = envelope ? tasks.map((t) => ({ ...t, _job: envelope })) : tasks;
      await enqueueTaskBatch(
        rinEnv,
        wrapped,
        options?.delaySeconds !== undefined ? { delaySeconds: options.delaySeconds } : undefined,
      );
      return "queue";
    },
    startJob: (spec) => createBackgroundJob(state.db, spec),
    scheduleDebouncedJob: (env, spec) => {
      const rinEnv = (env && Object.keys(env).length > 0 ? env : state.env) as unknown as RinEnv;
      return scheduleDebouncedBackgroundJob(state.db, rinEnv, spec);
    },
    cancelJob: (jobId) => cancelBackgroundJob(state.db, jobId),
    getJob: (jobId) => getJobById(state.db, jobId),
    findActiveJobByDedupeKey: (dedupeKey) => findActiveJobByDedupeKey(state.db, dedupeKey),
  };

  const markdownService: MarkdownService = {
    registerPreParser: (fn) => {
      state.preParsers.push(fn);
      return () => {
        const idx = state.preParsers.indexOf(fn);
        if (idx !== -1) state.preParsers.splice(idx, 1);
      };
    },
    registerPostRenderer: (fn) => {
      state.postRenderers.push(fn);
      return () => {
        const idx = state.postRenderers.indexOf(fn);
        if (idx !== -1) state.postRenderers.splice(idx, 1);
      };
    },
    getHooks: () => ({
      beforeParse: state.preParsers,
      afterRender: state.postRenderers,
    }),
  };

  const cacheService: CacheService = {
    invalidateIsolate: () => {
      state.invalidateIsolate();
    },
    registerTableProvenance: (rule) => registerTableProvenance(rule),
    registerSettingProvenance: (rule) => registerSettingProvenance(rule),
  };

  const authService: AuthService = createHostAuthService();

  const aiService: AiService = {
    async isConfigured() {
      const cfg = await readSetting<StoredAiConfig>(
        state.db,
        SETTING_KEYS.AI_CONFIG,
        DEFAULT_AI_CONFIG,
      );
      return Boolean(cfg.apiKey?.trim() || cfg.workersAiModel?.trim());
    },
    async generateText(prompt, options) {
      const cfg = await readSetting<StoredAiConfig>(
        state.db,
        SETTING_KEYS.AI_CONFIG,
        DEFAULT_AI_CONFIG,
      );
      const messages = options?.system
        ? [
            { role: "system" as const, content: options.system },
            { role: "user" as const, content: prompt },
          ]
        : [{ role: "user" as const, content: prompt }];
      const { runAiChatCompletion } = await import("../infra/ai-provider.ts");
      const res = await runAiChatCompletion(state.db, state.env, {
        messages,
        maxTokens: options?.maxTokens,
        preloadedAiConfig: cfg,
      });
      return res.ok ? (res.text ?? null) : null;
    },
  };

  const storageService: StorageService = {
    getPublicUrl: (key) => `/blob/${encodeStorageKey(key)}`,
    async putObject(key, body, contentType) {
      const s3 = await readSetting<StoredStorageConfig>(
        state.db,
        SETTING_KEYS.STORAGE_S3,
        DEFAULT_STORAGE_S3,
      );
      if (!state.env) throw new Error("ServerEnv unavailable for storage write");
      const bytes =
        typeof body === "string"
          ? new TextEncoder().encode(body)
          : body instanceof Uint8Array
            ? body
            : new Uint8Array(body);
      const { putStorageObject } = await import("../storage/operations.ts");
      await putStorageObject(state.env, s3, key, bytes, contentType);
    },
    async deleteObject(key) {
      if (!state.env) throw new Error("ServerEnv unavailable for storage delete");
      const r2 = resolveR2Bucket(state.env);
      const s3 = r2
        ? DEFAULT_STORAGE_S3
        : await readSetting<StoredStorageConfig>(
            state.db,
            SETTING_KEYS.STORAGE_S3,
            DEFAULT_STORAGE_S3,
          );
      const { deleteStorageObject } = await import("../storage/operations.ts");
      await deleteStorageObject(state.env, s3, key);
    },
  };

  const notificationProviders = new Map<string, NotificationProviderDefinition>();
  const notificationEvents = new Map<string, NotificationEventDefinition>();
  let notificationDispatcher: NotificationDispatchFn | null = null;

  const notifierService: NotifierService = {
    async notify(event, payload) {
      if (notificationDispatcher) {
        await notificationDispatcher(event, payload);
      }
    },
    async enqueue(event, payload) {
      if (!state.env) return;
      const queue = resolveTaskQueue(state.env);
      if (!queue) return;
      const siteOrigin =
        typeof payload.siteOrigin === "string" && payload.siteOrigin.trim()
          ? payload.siteOrigin.trim()
          : undefined;
      await queue.binding.send({
        type: "notifications:dispatch",
        data: { event, payload, ...(siteOrigin ? { siteOrigin } : {}) },
      });
    },
    registerProvider(provider) {
      notificationProviders.set(provider.id, provider);
      return () => {
        if (notificationProviders.get(provider.id) === provider) {
          notificationProviders.delete(provider.id);
        }
      };
    },
    registerEvent(eventDef) {
      notificationEvents.set(eventDef.id, eventDef);
      return () => {
        if (notificationEvents.get(eventDef.id) === eventDef) {
          notificationEvents.delete(eventDef.id);
        }
      };
    },
    listProviders() {
      return [...notificationProviders.values()];
    },
    listEvents() {
      return [...notificationEvents.values()];
    },
    setDispatcher(dispatcher) {
      notificationDispatcher = dispatcher;
      return () => {
        if (notificationDispatcher === dispatcher) {
          notificationDispatcher = null;
        }
      };
    },
  };

  return {
    db: dbService,
    settings: settingsService,
    router: routerService,
    cron: cronService,
    email: emailService,
    queue: queueService,
    markdown: markdownService,
    cache: cacheService,
    auth: authService,
    ai: aiService,
    storage: storageService,
    notifier: notifierService,
  };
}

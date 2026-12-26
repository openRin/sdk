import type { RinD1Database } from "@openrin/contracts";
import { bumpCacheEpoch, SETTING_KEYS } from "@openrin/core";
import type { InboundEmailMessage } from "@openrin/plugin-kernel/server";
import { normalizePrimaryD1Env, resolveMirrorBucket } from "./bindings/cf-bindings.ts";
import type { RinEnv, ServerEnv } from "./env.ts";
import {
  type AotPluginDispatch,
  type RegisteredServerPluginEntry,
  ServerPluginHost,
} from "./host/plugin-host.ts";
import { Router } from "./host/router.ts";
import { isD1ReadOnlyOrQuotaError } from "./infra/errors.ts";
import {
  createWriteProvenanceTracker,
  isPublicFallbackTag,
  lookupAffectedPages,
  wrapD1ForWriteTrace,
} from "./infra/input-provenance.ts";
import { getIsolateCache, invalidateIsolateCache } from "./infra/isolate-cache.ts";
import {
  advanceJobProgress,
  createBackgroundJob,
  createQueueTaskJobHandle,
  finishJob,
  getJobById,
  markJobRunning,
} from "./infra/task-manager.ts";
import type { BackgroundTaskPayload } from "./infra/task-queue.ts";

async function readCacheEpoch(db: D1Database): Promise<number> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.CACHE_EPOCH)
      .first<{ value_json?: string }>();
    const parsed = row?.value_json ? Number(JSON.parse(row.value_json)) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export interface HandleScheduledResult {
  invalidated: boolean;
  cacheEpoch?: number;
  mutatedTags?: string[];
  structuralTables?: string[];
}

function createBackgroundHost(
  db: D1Database,
  plugins: readonly RegisteredServerPluginEntry[] = [],
  staticLockedIds: readonly string[] = [],
  aotDispatch?: AotPluginDispatch,
): ServerPluginHost {
  const dummyApp = new Router<ServerEnv>();
  return new ServerPluginHost(dummyApp, db, plugins, staticLockedIds, aotDispatch);
}

export async function handleScheduled(
  controller: ScheduledController,
  env: RinEnv,
  ctx: ExecutionContext,
  communityPlugins: readonly RegisteredServerPluginEntry[] = [],
  staticLockedIds: readonly string[] = [],
  existingHost?: ServerPluginHost,
  aotDispatch?: AotPluginDispatch,
): Promise<HandleScheduledResult> {
  const resolvedEnv = normalizePrimaryD1Env(env);
  const db = resolvedEnv.DB;
  if (!db) {
    return { invalidated: false };
  }
  const host =
    existingHost ?? createBackgroundHost(db, communityPlugins, staticLockedIds, aotDispatch);
  try {
    await host.reconcileForCron(resolvedEnv, db);
  } catch (err) {
    if (isD1ReadOnlyOrQuotaError(err)) {
      console.error("[cron] Skipping scheduled run due to D1 quota/readonly error:", err);
      return { invalidated: false };
    }
    throw err;
  }
  const snapEpoch = getIsolateCache(resolvedEnv.DB ?? db).pluginSnapshot?.value?.epoch;
  const epochBefore = snapEpoch !== undefined ? snapEpoch : await readCacheEpoch(db);

  const tracker = createWriteProvenanceTracker();
  const tracedDb = wrapD1ForWriteTrace(db, tracker);
  await host.runCronAll({
    db: tracedDb as unknown as RinD1Database,
    env: { ...resolvedEnv, DB: tracedDb } as unknown as Record<string, unknown>,
    controller,
    execCtx: ctx,
  });

  let nextEpoch = await readCacheEpoch(db);
  const mutatedTags = [...tracker.mutatedTags];
  const structuralTables = [...tracker.structuralTables];
  let shouldInvalidate = nextEpoch > epochBefore || structuralTables.length > 0;
  if (!shouldInvalidate && mutatedTags.length > 0) {
    try {
      const lookup = await lookupAffectedPages(
        db,
        mutatedTags,
        200,
        resolveMirrorBucket(resolvedEnv)?.bucket,
      );
      shouldInvalidate =
        lookup.paths.length > 0 ||
        lookup.overflow ||
        (!lookup.hasIndex && mutatedTags.some(isPublicFallbackTag));
    } catch (err) {
      if (isD1ReadOnlyOrQuotaError(err)) {
        console.error("[cron] Skipping provenance lookup due to D1 quota/readonly error:", err);
        return { invalidated: false };
      }
      throw err;
    }
  }
  if (shouldInvalidate && nextEpoch <= epochBefore) {
    try {
      nextEpoch = await bumpCacheEpoch(db);
    } catch (err) {
      if (isD1ReadOnlyOrQuotaError(err)) {
        console.error("[cron] Skipping cache epoch bump due to D1 quota/readonly error:", err);
        return { invalidated: false };
      }
      throw err;
    }
  }
  if (shouldInvalidate) {
    invalidateIsolateCache(db);
    return {
      invalidated: true,
      cacheEpoch: nextEpoch,
      ...(mutatedTags.length > 0 ? { mutatedTags } : {}),
      ...(structuralTables.length > 0 ? { structuralTables } : {}),
    };
  }

  return { invalidated: false };
}

export async function handleQueue(
  batch: MessageBatch<unknown>,
  env: RinEnv,
  _ctx: ExecutionContext,
  communityPlugins: readonly RegisteredServerPluginEntry[] = [],
  staticLockedIds: readonly string[] = [],
  existingHost?: ServerPluginHost,
  aotDispatch?: AotPluginDispatch,
): Promise<HandleScheduledResult> {
  const resolvedEnv = normalizePrimaryD1Env(env);
  const db = resolvedEnv.DB;
  if (!db) {
    return { invalidated: false };
  }
  const host =
    existingHost ?? createBackgroundHost(db, communityPlugins, staticLockedIds, aotDispatch);
  try {
    await host.reconcileForQueue(resolvedEnv, db);
  } catch (err) {
    if (isD1ReadOnlyOrQuotaError(err)) {
      console.error("[queue] Dropping batch due to D1 quota/readonly error:", err);
      for (const message of batch.messages) {
        message.ack();
      }
      return { invalidated: false };
    }
    throw err;
  }
  const snapEpoch = getIsolateCache(resolvedEnv.DB ?? db).pluginSnapshot?.value?.epoch;
  const prevEpoch = snapEpoch !== undefined ? snapEpoch : await readCacheEpoch(db);

  const tracker = createWriteProvenanceTracker();
  const tracedDb = wrapD1ForWriteTrace(db, tracker);
  const tracedEnv = { ...resolvedEnv, DB: tracedDb };

  for (const message of batch.messages) {
    const task = message.body as BackgroundTaskPayload | null;
    const attempts = typeof message.attempts === "number" ? message.attempts : 1;
    const isFinalAttempt = attempts >= 3;
    const taskType = task?.type;
    const taskData = task?.data ?? {};
    const taskMeta = taskType ? host.state?.queueTaskMeta?.get(taskType) : undefined;
    const envJob = task?._job;
    let trackedJobId: string | null = envJob?.id ?? null;
    let trackedGeneration = envJob?.generation ?? 1;
    let autoCreatedJob = false;
    let handlerUpdatedJob = false;

    try {
      if (taskType) {
        if (trackedJobId) {
          const existingJob = await getJobById(db, trackedJobId);
          if (existingJob) {
            if (
              existingJob.status === "cancelled" ||
              existingJob.status === "completed" ||
              existingJob.status === "failed"
            ) {
              message.ack();
              continue;
            }
            if (envJob?.generation !== undefined && existingJob.generation > envJob.generation) {
              message.ack();
              continue;
            }
            trackedGeneration = existingJob.generation;
            if (existingJob.status === "scheduled" || existingJob.status === "queued") {
              await markJobRunning(db, trackedJobId);
            }
          } else {
            trackedJobId = null;
          }
        } else if (
          !taskMeta?.silent &&
          !envJob?.silent &&
          host.state?.queueHandlers?.has(taskType)
        ) {
          const stableDedupeKey =
            typeof message.id === "string" && message.id ? `qmsg:${message.id}` : null;
          const created = await createBackgroundJob(db, {
            type: taskType,
            pluginId: taskMeta?.pluginId ?? "core",
            title: taskMeta?.title ?? taskType,
            permission: taskMeta?.permission ?? "site:manage",
            dedupeKey: stableDedupeKey,
            total: 1,
            status: "running",
            retryable: taskMeta?.retryable,
            retryPayload: taskMeta?.retryable ? taskData : null,
            cacheScope: null,
          });
          if (created) {
            trackedJobId = created.id;
            trackedGeneration = created.generation;
            autoCreatedJob = true;
          }
        }

        const jobHandle = trackedJobId
          ? createQueueTaskJobHandle(db, trackedJobId, trackedGeneration, (info) => {
              if (info.terminal) handlerUpdatedJob = true;
            })
          : undefined;

        const handled = await host.dispatchQueueTask(taskType, taskData, {
          db: tracedDb as unknown as RinD1Database,
          env: tracedEnv as unknown as Record<string, unknown>,
          attempts,
          isFinalAttempt,
          ...(jobHandle ? { job: jobHandle } : {}),
        });
        if (!handled) {
          console.warn(
            `[queue] Dropping task "${taskType}" because no active plugin handles it (disabled or uninstalled).`,
          );
          if (trackedJobId && autoCreatedJob) {
            await finishJob(db, trackedJobId, "failed", {
              error: `No active handler for task "${taskType}"`,
            });
          }
        } else {
          if (trackedJobId && !handlerUpdatedJob && (autoCreatedJob || !envJob?.managed)) {
            await finishJob(db, trackedJobId, "completed");
          }
        }
      }
      message.ack();
    } catch (err) {
      if (isD1ReadOnlyOrQuotaError(err)) {
        console.error(
          `[queue] Dropping task "${taskType ?? "unknown"}" due to D1 quota/readonly error:`,
          err,
        );
        message.ack();
        continue;
      }
      console.error("[queue] Task processing failed, scheduling retry:", err);
      if (isFinalAttempt && trackedJobId && !handlerUpdatedJob) {
        const msg = err instanceof Error ? err.message : String(err);
        const recordPromise = autoCreatedJob
          ? finishJob(db, trackedJobId, "failed", { error: msg })
          : advanceJobProgress(db, trackedJobId, "failed", { error: msg });
        await recordPromise.catch((recordErr) => {
          console.error("[queue] Failed to record final job failure:", recordErr);
        });
      }
      const delaySeconds = Math.min(300, 10 * 2 ** Math.max(0, attempts - 1));
      message.retry({ delaySeconds });
    }
  }

  let nextEpoch = await readCacheEpoch(db);
  const mutatedTags = [...tracker.mutatedTags];
  const structuralTables = [...tracker.structuralTables];
  let shouldInvalidate = nextEpoch > prevEpoch;
  if (!shouldInvalidate && (mutatedTags.length > 0 || structuralTables.length > 0)) {
    try {
      const lookup = await lookupAffectedPages(
        db,
        mutatedTags,
        200,
        resolveMirrorBucket(resolvedEnv)?.bucket,
      );
      shouldInvalidate =
        lookup.paths.length > 0 ||
        lookup.overflow ||
        structuralTables.length > 0 ||
        (!lookup.hasIndex && mutatedTags.some(isPublicFallbackTag));
    } catch (err) {
      if (isD1ReadOnlyOrQuotaError(err)) {
        console.error("[queue] Skipping provenance lookup due to D1 quota/readonly error:", err);
        return { invalidated: false };
      }
      throw err;
    }
  }
  if (shouldInvalidate && nextEpoch <= prevEpoch) {
    try {
      nextEpoch = await bumpCacheEpoch(db);
    } catch (err) {
      if (isD1ReadOnlyOrQuotaError(err)) {
        console.error("[queue] Skipping cache epoch bump due to D1 quota/readonly error:", err);
        return { invalidated: false };
      }
      throw err;
    }
  }
  if (shouldInvalidate) {
    invalidateIsolateCache();
    return {
      invalidated: true,
      cacheEpoch: nextEpoch,
      ...(mutatedTags.length > 0 ? { mutatedTags } : {}),
      ...(structuralTables.length > 0 ? { structuralTables } : {}),
    };
  }
  return { invalidated: false };
}

export async function handleEmail(
  message: InboundEmailMessage,
  env: RinEnv,
  ctx: ExecutionContext,
  communityPlugins: readonly RegisteredServerPluginEntry[] = [],
  staticLockedIds: readonly string[] = [],
  existingHost?: ServerPluginHost,
  aotDispatch?: AotPluginDispatch,
): Promise<{ handled: boolean }> {
  const resolvedEnv = normalizePrimaryD1Env(env);
  const db = resolvedEnv.DB;
  if (!db) {
    message.setReject("Database not configured");
    return { handled: false };
  }
  const host =
    existingHost ?? createBackgroundHost(db, communityPlugins, staticLockedIds, aotDispatch);
  try {
    await host.reconcileForEmail(resolvedEnv, db);
  } catch (err) {
    if (isD1ReadOnlyOrQuotaError(err)) {
      console.error("[email] Skipping email handling due to D1 quota/readonly error:", err);
      return { handled: false };
    }
    throw err;
  }
  const count = await host.runEmailAll({
    db: db as unknown as RinD1Database,
    env: resolvedEnv as unknown as Record<string, unknown>,
    message,
    execCtx: ctx,
  });
  if (count === 0) {
    message.setReject("Recipient address not configured");
    return { handled: false };
  }
  return { handled: true };
}

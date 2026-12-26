import type { InboundEmailMessage } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import {
  handleEmail as serverHandleEmail,
  handleQueue as serverHandleQueue,
  handleScheduled as serverHandleScheduled,
} from "@openrin/server/runtime";
import { invalidateEdgeEpoch } from "../lib/edge-cache.ts";
import { invalidateIsolateCaches } from "../lib/isolate-cache.ts";
import { getWorkerAppConfig } from "../runtime-config.ts";

export async function handleQueue(
  batch: MessageBatch<unknown>,
  env: RinEnv,
  ctx: ExecutionContext,
): Promise<void> {
  const config = getWorkerAppConfig();
  const runDefault = async (messages: Message<unknown>[]) => {
    const subBatch =
      messages.length === batch.messages.length
        ? batch
        : ({ ...batch, messages } as MessageBatch<unknown>);
    const result = await serverHandleQueue(
      subBatch,
      env,
      ctx,
      config.serverPlugins,
      config.forcedModuleIds,
      undefined,
      config.aotDispatch,
    );
    if (result.invalidated) {
      invalidateIsolateCaches();
      if (env.SITE_ORIGIN) {
        await invalidateEdgeEpoch(env.SITE_ORIGIN, result.cacheEpoch);
      }
    }
    return result;
  };

  if (config.hooks?.onQueueBatch) {
    await config.hooks.onQueueBatch(batch, env, ctx, runDefault);
    return;
  }
  await runDefault([...batch.messages]);
}

export async function handleScheduled(
  controller: ScheduledController,
  env: RinEnv,
  ctx: ExecutionContext,
): Promise<void> {
  const config = getWorkerAppConfig();
  const result = await serverHandleScheduled(
    controller,
    env,
    ctx,
    config.serverPlugins,
    config.forcedModuleIds,
    undefined,
    config.aotDispatch,
  );
  if (result.invalidated) {
    invalidateIsolateCaches();
    if (env.SITE_ORIGIN) {
      await invalidateEdgeEpoch(env.SITE_ORIGIN, result.cacheEpoch);
    }
  }
}

export async function handleEmail(
  message: InboundEmailMessage,
  env: RinEnv,
  ctx: ExecutionContext,
): Promise<void> {
  const config = getWorkerAppConfig();
  await serverHandleEmail(
    message,
    env,
    ctx,
    config.serverPlugins,
    config.forcedModuleIds,
    undefined,
    config.aotDispatch,
  );
}

import { resolveTaskQueue } from "../bindings/cf-bindings.ts";
import type { RinEnv } from "../env.ts";
import { AppError } from "./errors.ts";

export interface BackgroundTaskJobEnvelope {
  id: string;
  generation?: number;
  managed?: boolean;
  silent?: boolean;
}

export interface BackgroundTaskPayload {
  type: string;
  data: Record<string, unknown>;
  _job?: BackgroundTaskJobEnvelope;
}

export interface EnqueueTaskOptions {
  delaySeconds?: number;
}

export function requireTaskQueue(env: RinEnv) {
  const queue = resolveTaskQueue(env);
  if (!queue) {
    throw new AppError("INTERNAL_ERROR", 503, "queue.notConfigured");
  }
  return queue;
}

function normalizeDelaySeconds(raw: number | undefined): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return undefined;
  }
  return Math.min(43_200, Math.round(raw));
}

export async function enqueueTask(
  env: RinEnv,
  task: BackgroundTaskPayload,
  options?: EnqueueTaskOptions,
): Promise<void> {
  const queue = requireTaskQueue(env);
  const delaySeconds = normalizeDelaySeconds(options?.delaySeconds);
  const binding = queue.binding as Queue<unknown> & {
    send: (body: unknown, opts?: { delaySeconds?: number }) => Promise<void>;
  };
  if (delaySeconds !== undefined) {
    await binding.send(task, { delaySeconds });
    return;
  }
  await binding.send(task);
}

export async function enqueueTaskBatch(
  env: RinEnv,
  tasks: readonly BackgroundTaskPayload[],
  options?: EnqueueTaskOptions,
): Promise<void> {
  if (tasks.length === 0) return;
  const queue = requireTaskQueue(env);
  const delaySeconds = normalizeDelaySeconds(options?.delaySeconds);
  const binding = queue.binding as Queue<unknown> & {
    send: (body: unknown, opts?: { delaySeconds?: number }) => Promise<void>;
    sendBatch?: (
      messages: Array<{ body: unknown; delaySeconds?: number }>,
      opts?: { delaySeconds?: number },
    ) => Promise<void>;
  };
  if (typeof binding.sendBatch === "function") {
    for (let i = 0; i < tasks.length; i += 100) {
      const chunk = tasks
        .slice(i, i + 100)
        .map((body) => (delaySeconds !== undefined ? { body, delaySeconds } : { body }));
      await binding.sendBatch(chunk);
    }
    return;
  }
  for (const task of tasks) {
    if (delaySeconds !== undefined) {
      await binding.send(task, { delaySeconds });
    } else {
      await binding.send(task);
    }
  }
}

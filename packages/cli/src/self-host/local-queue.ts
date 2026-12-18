export interface LocalTaskQueueOptions {
  readonly queueName?: string;
  readonly maxRetries?: number;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly maxQueueSize?: number;
}

export type LocalTaskQueue<T = unknown> = Queue<T> & {
  drain(timeoutMs?: number): Promise<void>;
  shutdown(timeoutMs?: number): Promise<void>;
  stop(): void;
};

interface QueuedEntry<T> {
  readonly id: string;
  readonly body: T;
  readonly timestamp: Date;
  attempts: number;
}

const MAX_TIMEOUT_MS = 2_147_483_647;

export function createLocalTaskQueue<T = unknown>(
  dispatchBatch: (batch: MessageBatch<T>) => Promise<void> | void,
  options: LocalTaskQueueOptions = {},
): LocalTaskQueue<T> {
  const queueName = options.queueName ?? "local-task-queue";
  const maxRetries = Math.max(1, options.maxRetries ?? 3);
  const baseBackoffMs = Math.max(0, options.baseBackoffMs ?? 1_000);
  const maxBackoffMs = Math.max(baseBackoffMs, options.maxBackoffMs ?? 60_000);
  const maxQueueSize = Math.max(1, options.maxQueueSize ?? 10_000);

  const pending: QueuedEntry<T>[] = [];
  const retryTimers = new Set<ReturnType<typeof setTimeout>>();
  const drainWaiters: Array<() => void> = [];
  let activePump: Promise<void> | null = null;
  let running = false;
  let accepting = true;
  let stopped = false;

  function isIdle(): boolean {
    return !running && pending.length === 0 && retryTimers.size === 0;
  }

  function notifyIdle(): void {
    if (!isIdle()) return;
    while (drainWaiters.length > 0) {
      drainWaiters.shift()?.();
    }
  }

  function schedulePump(): void {
    if (running || stopped || pending.length === 0) return;
    running = true;
    activePump = Promise.resolve()
      .then(() => pump())
      .catch((err) => {
        console.error("[openrin queue] Unexpected pump failure:", err);
      });
  }

  function scheduleDelayed(entry: QueuedEntry<T>, delayMs: number): void {
    if (stopped) {
      notifyIdle();
      return;
    }
    const clampedDelay = Math.min(Math.max(0, Math.trunc(delayMs)), MAX_TIMEOUT_MS);
    const timer = setTimeout(() => {
      retryTimers.delete(timer);
      if (stopped) {
        notifyIdle();
        return;
      }
      pending.push(entry);
      schedulePump();
    }, clampedDelay);
    retryTimers.add(timer);
  }

  function scheduleRetry(entry: QueuedEntry<T>, explicitDelaySeconds?: number): void {
    if (stopped) {
      notifyIdle();
      return;
    }
    const nextAttempt = entry.attempts + 1;
    if (nextAttempt > maxRetries) {
      console.error(
        `[openrin queue] Dropping message ${entry.id} after ${entry.attempts} attempt(s).`,
      );
      notifyIdle();
      return;
    }
    const delayMs =
      explicitDelaySeconds !== undefined &&
      Number.isFinite(explicitDelaySeconds) &&
      explicitDelaySeconds >= 0
        ? explicitDelaySeconds * 1_000
        : Math.min(baseBackoffMs * 2 ** (entry.attempts - 1), maxBackoffMs);
    entry.attempts = nextAttempt;
    scheduleDelayed(entry, delayMs);
  }

  async function pump(): Promise<void> {
    try {
      while (!stopped && pending.length > 0) {
        const entry = pending.shift()!;
        let acked = false;
        let retried = false;
        let retryDelaySeconds: number | undefined;

        const message: Message<T> = {
          id: entry.id,
          timestamp: entry.timestamp,
          body: entry.body,
          attempts: entry.attempts,
          ack() {
            acked = true;
          },
          retry(retryOpts) {
            retried = true;
            retryDelaySeconds = retryOpts?.delaySeconds;
          },
        };

        const batch: MessageBatch<T> = {
          queue: queueName,
          messages: [message],
          metadata: {},
          ackAll() {
            acked = true;
          },
          retryAll(retryOpts?: QueueRetryOptions) {
            retried = true;
            retryDelaySeconds = retryOpts?.delaySeconds;
          },
        } as unknown as MessageBatch<T>;

        try {
          await dispatchBatch(batch);
          if (retried && !acked) {
            scheduleRetry(entry, retryDelaySeconds);
          }
        } catch (err) {
          console.error(`[openrin queue] Unhandled batch error for ${entry.id}:`, err);
          if (!acked) {
            scheduleRetry(entry, retryDelaySeconds);
          }
        }
      }
    } finally {
      running = false;
      activePump = null;
      if (!stopped && pending.length > 0) {
        schedulePump();
      } else {
        notifyIdle();
      }
    }
  }

  function ensureCapacity(count: number): void {
    if (pending.length + retryTimers.size + count > maxQueueSize) {
      throw new Error(`Local task queue "${queueName}" is full (limit: ${maxQueueSize})`);
    }
  }

  function enqueue(body: T, delaySeconds?: number): void {
    if (stopped || !accepting) return;
    const entry: QueuedEntry<T> = {
      id: crypto.randomUUID(),
      body,
      timestamp: new Date(),
      attempts: 1,
    };
    if (delaySeconds !== undefined && Number.isFinite(delaySeconds) && delaySeconds > 0) {
      scheduleDelayed(entry, delaySeconds * 1_000);
      return;
    }
    pending.push(entry);
    schedulePump();
  }

  function clearPendingAndTimers(): void {
    stopped = true;
    accepting = false;
    pending.length = 0;
    for (const timer of retryTimers) {
      clearTimeout(timer);
    }
    retryTimers.clear();
    notifyIdle();
  }

  async function drain(timeoutMs?: number): Promise<void> {
    if (isIdle()) return;
    let waiter: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await new Promise<void>((resolvePromise) => {
        waiter = resolvePromise;
        drainWaiters.push(resolvePromise);
        if (timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs >= 0) {
          timer = setTimeout(resolvePromise, Math.min(Math.trunc(timeoutMs), MAX_TIMEOUT_MS));
          timer.unref?.();
        }
      });
    } finally {
      if (timer) clearTimeout(timer);
      if (waiter) {
        const idx = drainWaiters.indexOf(waiter);
        if (idx !== -1) drainWaiters.splice(idx, 1);
      }
    }
  }

  return {
    async send(body: T, sendOptions?: QueueSendOptions): Promise<QueueSendResponse> {
      if (stopped || !accepting) {
        return { metadata: {} } as unknown as QueueSendResponse;
      }
      ensureCapacity(1);
      enqueue(body, sendOptions?.delaySeconds);
      return { metadata: {} } as unknown as QueueSendResponse;
    },
    async sendBatch(
      messages: Iterable<MessageSendRequest<T>>,
      batchOptions?: QueueSendBatchOptions,
    ): Promise<QueueSendBatchResponse> {
      if (stopped || !accepting) {
        return { metadata: {} } as unknown as QueueSendBatchResponse;
      }
      const list = Array.from(messages);
      ensureCapacity(list.length);
      for (const item of list) {
        enqueue(item.body, item.delaySeconds ?? batchOptions?.delaySeconds);
      }
      return { metadata: {} } as unknown as QueueSendBatchResponse;
    },
    async metrics() {
      return { backlogCount: pending.length + retryTimers.size, backlogBytes: 0 };
    },
    drain,
    async shutdown(timeoutMs = 5_000): Promise<void> {
      accepting = false;
      await drain(timeoutMs);
      clearPendingAndTimers();
      if (activePump) {
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          await Promise.race([
            activePump,
            new Promise<void>((resolvePromise) => {
              timer = setTimeout(resolvePromise, Math.max(0, Math.min(timeoutMs, 3_000)));
              timer.unref?.();
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
    },
    stop(): void {
      clearPendingAndTimers();
    },
  } as unknown as LocalTaskQueue<T>;
}

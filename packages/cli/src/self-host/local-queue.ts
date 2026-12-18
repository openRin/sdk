export interface LocalTaskQueueOptions {
  readonly queueName?: string;
  readonly maxRetries?: number;
  readonly baseBackoffMs?: number;
}

export type LocalTaskQueue<T = unknown> = Queue<T> & {
  drain(): Promise<void>;
  stop(): void;
};

interface QueuedEntry<T> {
  readonly id: string;
  readonly body: T;
  readonly timestamp: Date;
  attempts: number;
}

export function createLocalTaskQueue<T = unknown>(
  dispatchBatch: (batch: MessageBatch<T>) => Promise<void> | void,
  options: LocalTaskQueueOptions = {},
): LocalTaskQueue<T> {
  const queueName = options.queueName ?? "local-task-queue";
  const maxRetries = Math.max(1, options.maxRetries ?? 3);
  const baseBackoffMs = Math.max(0, options.baseBackoffMs ?? 1_000);

  const pending: QueuedEntry<T>[] = [];
  const retryTimers = new Set<ReturnType<typeof setTimeout>>();
  const drainWaiters: Array<() => void> = [];
  let running = false;
  let stopped = false;

  function notifyIdle(): void {
    if (running || pending.length > 0 || retryTimers.size > 0) return;
    while (drainWaiters.length > 0) {
      drainWaiters.shift()?.();
    }
  }

  function schedulePump(): void {
    if (running || stopped || pending.length === 0) return;
    running = true;
    queueMicrotask(() => {
      void pump();
    });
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
      explicitDelaySeconds !== undefined && explicitDelaySeconds >= 0
        ? explicitDelaySeconds * 1_000
        : baseBackoffMs * 2 ** (entry.attempts - 1);
    entry.attempts = nextAttempt;
    const timer = setTimeout(() => {
      retryTimers.delete(timer);
      if (stopped) {
        notifyIdle();
        return;
      }
      pending.push(entry);
      schedulePump();
    }, delayMs);
    retryTimers.add(timer);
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
      if (!stopped && pending.length > 0) {
        schedulePump();
      } else {
        notifyIdle();
      }
    }
  }

  function enqueue(body: T): void {
    if (stopped) return;
    pending.push({
      id: crypto.randomUUID(),
      body,
      timestamp: new Date(),
      attempts: 1,
    });
    schedulePump();
  }

  return {
    async send(body: T): Promise<QueueSendResponse> {
      enqueue(body);
      return { metadata: {} } as unknown as QueueSendResponse;
    },
    async sendBatch(messages: Iterable<MessageSendRequest<T>>): Promise<QueueSendBatchResponse> {
      for (const item of messages) {
        enqueue(item.body);
      }
      return { metadata: {} } as unknown as QueueSendBatchResponse;
    },
    async metrics() {
      return { backlogCount: pending.length, backlogBytes: 0 };
    },
    async drain(): Promise<void> {
      if (!running && pending.length === 0 && retryTimers.size === 0) return;
      await new Promise<void>((resolvePromise) => {
        drainWaiters.push(resolvePromise);
      });
    },
    stop(): void {
      stopped = true;
      pending.length = 0;
      for (const timer of retryTimers) {
        clearTimeout(timer);
      }
      retryTimers.clear();
      notifyIdle();
    },
  } as unknown as LocalTaskQueue<T>;
}

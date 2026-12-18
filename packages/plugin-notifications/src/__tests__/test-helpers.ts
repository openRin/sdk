import type { RegisteredServerPluginEntry } from "@openrin/server";
import { handleQueue } from "@openrin/server/runtime";
import { authServerPlugin } from "../../../plugin-auth/src/server.ts";
import { notificationsServerPlugin } from "../server.ts";

const mkManifest = (id: string) => ({
  id,
  name: id,
  description: id,
  version: "1.0.0",
  defaultEnabled: true,
  slots: [],
  community: false,
  locked: false,
});

export const TEST_BUILTIN_PLUGINS: readonly RegisteredServerPluginEntry[] = [
  {
    id: "auth",
    defaultEnabled: true,
    manifest: mkManifest("auth"),
    load: () => authServerPlugin,
  },
  {
    id: "notifications",
    defaultEnabled: true,
    manifest: mkManifest("notifications"),
    load: () => notificationsServerPlugin,
  },
];

export function createMockTaskQueue() {
  const messages: Array<{ body: unknown; ack: () => void; retry: () => void }> = [];
  const binding = {
    async send(body: unknown) {
      messages.push({ body, ack() {}, retry() {} });
    },
    async sendBatch(items: Array<{ body: unknown }>) {
      for (const item of items) {
        messages.push({ body: item.body, ack() {}, retry() {} });
      }
    },
  };
  return { messages, binding };
}

export async function drainMockTaskQueue(
  queue: ReturnType<typeof createMockTaskQueue>,
  env: Record<string, unknown>,
) {
  while (queue.messages.length > 0) {
    const msg = queue.messages.shift()!;
    await handleQueue(
      { queue: "rin-tasks", messages: [msg] } as unknown as MessageBatch<unknown>,
      env as never,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
      TEST_BUILTIN_PLUGINS,
    );
  }
}

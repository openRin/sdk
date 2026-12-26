import { afterEach, describe, expect, test } from "bun:test";
import type { InboundEmailMessage } from "@openrin/plugin-kernel/server";
import type { RegisteredServerPluginEntry, RinEnv } from "@openrin/server";
import { handleEmail, handleScheduled } from "../handlers/background.ts";
import { setWorkerAppConfig } from "../runtime-config.ts";

const originalCachesDescriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");

function installMockCaches() {
  const entries = new Map<string, Response>();
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    writable: true,
    value: {
      default: {
        match: async (req: RequestInfo | URL) => {
          const key = req instanceof Request ? req.url : String(req);
          const found = entries.get(key);
          return found ? found.clone() : undefined;
        },
        put: async (req: RequestInfo | URL, res: Response) => {
          const key = req instanceof Request ? req.url : String(req);
          entries.set(key, res.clone());
        },
      } as unknown as Cache,
    },
  });
  return entries;
}

afterEach(() => {
  if (originalCachesDescriptor) {
    Object.defineProperty(globalThis, "caches", originalCachesDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "caches");
  }
});

describe("web-host background handlers forward aotDispatch and cacheEpoch", () => {
  test("handleScheduled forwards aotDispatch and persists result.cacheEpoch", async () => {
    const cacheEntries = installMockCaches();
    const loaded: string[] = [];

    const makePlugin = (id: string, kind: "cron" | "other"): RegisteredServerPluginEntry => ({
      id,
      defaultEnabled: true,
      manifest: {
        id,
        name: id,
        description: "",
        defaultEnabled: true,
        slots: [],
      },
      load: () => {
        loaded.push(id);
        return {
          id,
          defaultEnabled: true,
          apply(ctx) {
            if (kind === "cron") {
              ctx.require("cron").register("cron-only:job", async (cronCtx) => {
                await (cronCtx.db as unknown as D1Database)
                  .prepare("UPDATE site_settings SET value_json = ? WHERE key = ?")
                  .bind('"Updated"', "site.name")
                  .run();
              });
            }
          },
        };
      },
    });

    const db = {
      prepare: (sql: string) => {
        let params: unknown[] = [];
        const stmt = {
          bind: function (...values: unknown[]) {
            params = values;
            return stmt;
          },
          first: async () => {
            if (sql.includes("INSERT INTO site_settings") && params.includes("cache.epoch")) {
              return { value_json: "9" };
            }
            if (sql.includes("site_settings")) return { value_json: "1" };
            return null;
          },
          all: async () => {
            if (sql.includes("INSERT INTO site_settings") && params.includes("cache.epoch")) {
              return { success: true, results: [{ value_json: "9" }], meta: {} };
            }
            return { success: true, results: [], meta: {} };
          },
          run: async () => ({ success: true, results: [], meta: { changes: 1 } }),
        };
        return stmt;
      },
      batch: async () => [],
    } as unknown as D1Database;

    setWorkerAppConfig({
      themes: [],
      serverPlugins: [makePlugin("cron-only", "cron"), makePlugin("other-plugin", "other")],
      ssrPlugins: [],
      featureManifests: [],
      forcedModuleIds: [],
      aotDispatch: {
        resolveRoutePluginIds: () => [],
        eventSubscribers: {},
        cronPluginIds: ["cron-only"],
        queuePluginIds: [],
        emailPluginIds: [],
      },
    });

    await handleScheduled(
      {} as ScheduledController,
      { DB: db, SITE_ORIGIN: "https://site.example" } as RinEnv,
      { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
    );

    expect(loaded).toEqual(["cron-only"]);
    const epochMarker = cacheEntries.get("https://site.example/__rin_meta/epoch");
    expect(epochMarker).toBeDefined();
    const payload = (await epochMarker!.json()) as { cacheEpoch: number };
    expect(payload.cacheEpoch).toBe(9);
  });

  test("handleEmail forwards aotDispatch to only load email subscribers", async () => {
    const loaded: string[] = [];
    const makePlugin = (id: string, kind: "email" | "other"): RegisteredServerPluginEntry => ({
      id,
      defaultEnabled: true,
      manifest: {
        id,
        name: id,
        description: "",
        defaultEnabled: true,
        slots: [],
      },
      load: () => {
        loaded.push(id);
        return {
          id,
          defaultEnabled: true,
          apply(ctx) {
            if (kind === "email") {
              ctx.require("email").register("email-only:inbound", () => {});
            }
          },
        };
      },
    });

    const db = {
      prepare: () => ({
        bind: function () {
          return this;
        },
        first: async () => null,
        all: async () => ({ success: true, results: [], meta: {} }),
        run: async () => ({ success: true, results: [], meta: {} }),
      }),
      batch: async () => [],
    } as unknown as D1Database;

    setWorkerAppConfig({
      themes: [],
      serverPlugins: [makePlugin("email-only", "email"), makePlugin("other-plugin", "other")],
      ssrPlugins: [],
      featureManifests: [],
      forcedModuleIds: [],
      aotDispatch: {
        resolveRoutePluginIds: () => [],
        eventSubscribers: {},
        cronPluginIds: [],
        queuePluginIds: [],
        emailPluginIds: ["email-only"],
      },
    });

    let rejected: string | undefined;
    await handleEmail(
      {
        from: "sender@example.com",
        to: "inbox@example.com",
        setReject: (reason: string) => {
          rejected = reason;
        },
      } as unknown as InboundEmailMessage,
      { DB: db } as RinEnv,
      { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
    );

    expect(loaded).toEqual(["email-only"]);
    expect(rejected).toBeUndefined();
  });
});

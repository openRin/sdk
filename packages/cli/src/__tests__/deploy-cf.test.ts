import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  applyWorkerCronsEnv,
  extractDeployedUrl,
  isD1PermissionError,
  readPluginWorkerRoutes,
  resolveD1DatabaseIdFromBindings,
  resolveD1Location,
  resolveDeployTargetNames,
  resolveQueueName,
} from "../cloudflare/deploy-cf.ts";

describe("deploy-cf helpers", () => {
  test("prefers matching workers.dev URL and escapes regex metacharacters", () => {
    const out = `
Deployed rin.v2 triggers (1.20 sec)
  https://other-worker.acct.workers.dev
  https://rin.v2.acct.workers.dev
`;
    expect(extractDeployedUrl(out, "rin.v2")).toBe("https://rin.v2.acct.workers.dev");
  });

  test("falls back to custom domain URLs when workers.dev is disabled", () => {
    const outWithUrl = `
Deployed rin-next triggers (0.95 sec)
  https://blog.example.com/*
`;
    expect(extractDeployedUrl(outWithUrl, "rin-next")).toBe("https://blog.example.com");

    const outWithCustomDomain = `
Deployed rin-next triggers (0.95 sec)
  blog.example.com (custom domain)
`;
    expect(extractDeployedUrl(outWithCustomDomain, "rin-next")).toBe("https://blog.example.com");
  });

  test("resolveDeployTargetNames prefers env overrides, then wrangler.jsonc, then defaults", () => {
    expect(resolveDeployTargetNames({}, {})).toEqual({
      workerName: "rin-next",
      dbName: "rin-next",
    });
    expect(
      resolveDeployTargetNames(
        { name: "my-blog", d1_databases: [{ binding: "DB", database_name: "my-blog-db" }] },
        {},
      ),
    ).toEqual({ workerName: "my-blog", dbName: "my-blog-db" });
    expect(
      resolveDeployTargetNames(
        { name: "my-blog", d1_databases: [{ binding: "DB", database_name: "my-blog-db" }] },
        { WORKER_NAME: "override-w", DB_NAME: "override-db" },
      ),
    ).toEqual({ workerName: "override-w", dbName: "override-db" });
  });

  test("resolveD1DatabaseIdFromBindings extracts DB uuid from remote worker bindings", () => {
    expect(
      resolveD1DatabaseIdFromBindings([
        { type: "r2_bucket", name: "MEDIA_BUCKET", bucket_name: "media" },
        { type: "d1", name: "DB", id: "11111111-2222-3333-4444-555555555555" },
      ]),
    ).toBe("11111111-2222-3333-4444-555555555555");
    expect(resolveD1DatabaseIdFromBindings([{ type: "d1", name: "OTHER", id: "abc" }])).toBeNull();
  });

  test("isD1PermissionError detects Cloudflare auth/permission failures", () => {
    expect(isD1PermissionError(new Error("Authentication error [code: 10000]"))).toBe(true);
    expect(isD1PermissionError(new Error("Command failed (1): wrangler d1 list"))).toBe(false);
  });

  test("resolveD1Location defaults to apac, honors env overrides, and rejects invalid regions", () => {
    expect(resolveD1Location({})).toBe("apac");
    expect(resolveD1Location({ D1_LOCATION: "wnam" })).toBe("wnam");
    expect(resolveD1Location({ DB_LOCATION: "WEUR" })).toBe("weur");
    expect(() => resolveD1Location({ D1_LOCATION: "invalid-region" })).toThrow();
  });

  test("resolveQueueName prefers QUEUE_NAME env, then wrangler.jsonc, then <workerName>-tasks", () => {
    expect(resolveQueueName({}, "rin-next", {})).toBe("rin-next-tasks");
    expect(
      resolveQueueName(
        { queues: { producers: [{ queue: "custom-q", binding: "TASK_QUEUE" }] } },
        "rin-next",
        {},
      ),
    ).toBe("custom-q");
    expect(
      resolveQueueName(
        { queues: { producers: [{ queue: "custom-q", binding: "TASK_QUEUE" }] } },
        "rin-next",
        { QUEUE_NAME: "override-q" },
      ),
    ).toBe("override-q");
  });

  test("readPluginWorkerRoutes reads, trims, deduplicates, and tolerates missing/invalid files", () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-deploy-routes-"));
    try {
      expect(readPluginWorkerRoutes(dir)).toEqual([]);

      const genDir = resolve(dir, ".rin/generated");
      mkdirSync(genDir, { recursive: true });
      const assetsPath = resolve(genDir, "plugin-assets.json");

      writeFileSync(assetsPath, "{not-json", "utf8");
      expect(readPluginWorkerRoutes(dir)).toEqual([]);

      writeFileSync(assetsPath, JSON.stringify({ workerRoutes: "bad" }), "utf8");
      expect(readPluginWorkerRoutes(dir)).toEqual([]);

      writeFileSync(
        assetsPath,
        JSON.stringify({ workerRoutes: [" /alpha ", "/beta", "/alpha", "", 123] }),
        "utf8",
      );
      expect(readPluginWorkerRoutes(dir)).toEqual(["/alpha", "/beta"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("applyWorkerCronsEnv preserves default crons, overrides lists, and opts out on none/off/false", () => {
    const cfg1: { triggers?: { crons?: string[] } } = { triggers: { crons: ["0 * * * *"] } };
    applyWorkerCronsEnv(cfg1, undefined);
    expect(cfg1.triggers?.crons).toEqual(["0 * * * *"]);

    const cfg2: { triggers?: { crons?: string[] } } = { triggers: { crons: ["0 * * * *"] } };
    applyWorkerCronsEnv(cfg2, "*/30 * * * *, 0 3 * * *");
    expect(cfg2.triggers?.crons).toEqual(["*/30 * * * *", "0 3 * * *"]);

    for (const offValue of ["none", "OFF", "false", " False "]) {
      const cfg = { triggers: { crons: ["0 * * * *"] } };
      applyWorkerCronsEnv(cfg, offValue);
      expect(cfg.triggers).toBeUndefined();
    }
  });

  test("parseWorkerCronsEnv returns null for unset, [] for off/none/false, and list otherwise", async () => {
    const { parseWorkerCronsEnv } = await import("../cloudflare/deploy-cf-helpers.ts");
    expect(parseWorkerCronsEnv(undefined)).toBeNull();
    expect(parseWorkerCronsEnv("   ")).toBeNull();
    expect(parseWorkerCronsEnv("off")).toEqual([]);
    expect(parseWorkerCronsEnv("NONE")).toEqual([]);
    expect(parseWorkerCronsEnv("false")).toEqual([]);
    expect(parseWorkerCronsEnv("0 * * * *, 30 2 * * *")).toEqual(["0 * * * *", "30 2 * * *"]);
  });
});

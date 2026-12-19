/// <reference types="bun" />
import assert from "node:assert/strict";
import { SETTING_KEYS, SITE_SQL } from "../../packages/core/src/index.ts";
import { createPluginKvStore } from "../../packages/db/src/plugin-storage.ts";
import { EdgeD1Driver } from "../../packages/edge-core/src/drivers/d1-driver.ts";
import type { NotifierService } from "../../packages/plugin-kernel/src/server.ts";
import { dispatchNotificationEvent } from "../../packages/plugin-notifications/src/server/dispatcher.ts";
import { createNotificationsRoutes } from "../../packages/plugin-notifications/src/server/routes.ts";
import type { RinEnv, ServerEnv } from "../../packages/server/src/env.ts";
import { Router } from "../../packages/server/src/host/router.ts";
import { AppError } from "../../packages/server/src/infra/errors.ts";
import { createAdminBootstrapHandler } from "../../packages/server/src/routes/admin-bootstrap.ts";
import { collectOrphanPluginData } from "../../packages/server/src/routes/admin-plugins-purge.ts";
import {
  invalidateMetaSettingCaches,
  serveBlobKey,
} from "../../packages/server/src/routes/meta-blob.ts";
import {
  handleMcpFastRequest,
  invalidateMcpFastAuthCache,
} from "../../packages/web-host/src/handlers/mcp-fast.ts";
import { setWorkerAppConfig } from "../../packages/web-host/src/runtime-config.ts";
import type { InstrumentedD1 } from "./db.ts";
import type { SeedContext } from "./seed.ts";

export const MAX_SCENARIO_MS = 50;

export interface ScenarioResult {
  id: number;
  name: string;
  latencyMs: number;
  rtts: number;
  queries: number;
  wireBytes: number;
  planSummary: string;
  passed: boolean;
  error?: string;
}

type ScenarioFn = (
  inst: InstrumentedD1,
  ctx: SeedContext,
) => Promise<{
  planSummary: string;
  note?: string;
  rttsOverride?: number;
  queriesOverride?: number;
  wireBytesOverride?: number;
}>;

function compactPlan(plan: string, maxLen = 72): string {
  const cleaned = plan.replace(/\s+/g, " ").trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

function buildScenarios(): Array<{ id: number; name: string; run: ScenarioFn }> {
  return [
    {
      id: 1,
      name: "SITE_SQL covering index (250 pub / 250×16KB priv)",
      async run(inst, ctx) {
        const res = await inst.db.prepare(SITE_SQL).all<{ key: string; value_json: string }>();
        const metrics = inst.snapshot();
        const plan = inst.explain(SITE_SQL);

        assert.ok(
          plan.includes("USING COVERING INDEX site_settings_public_idx"),
          `Expected covering index site_settings_public_idx, got: ${plan}`,
        );
        assert.equal(metrics.rtts, 1, `Expected 1 RTT, got ${metrics.rtts}`);
        assert.equal(
          res.results.length,
          ctx.publicSettingCount,
          "Expected exactly 250 public rows",
        );
        assert.ok(
          res.results.every(
            (r) => !r.key.startsWith("priv.") && r.key !== SETTING_KEYS.PLUGIN_CONFIGS,
          ),
          "Private settings leaked into SITE_SQL result",
        );
        assert.ok(
          metrics.wireBytes < 65_536,
          `Expected <64KB wire payload (no 16KB private blobs), got ${metrics.wireBytes}`,
        );
        return { planSummary: compactPlan(plan) };
      },
    },
    {
      id: 2,
      name: "auth:prune-sessions (16k exp / 4k active)",
      async run(inst, ctx) {
        const sql = "DELETE FROM sessions WHERE expires_at < ?";
        const plan = inst.explain(sql, [ctx.nowIso]);
        const res = await inst.db.prepare(sql).bind(ctx.nowIso).run();
        const remaining = inst.sqlite.query("SELECT COUNT(*) AS cnt FROM sessions").get() as {
          cnt: number;
        };
        const metrics = inst.snapshot();

        assert.ok(
          plan.includes("sessions_expires_at_idx"),
          `Expected sessions_expires_at_idx, got: ${plan}`,
        );
        assert.equal(metrics.rtts, 1, `Expected 1 RTT, got ${metrics.rtts}`);
        assert.equal(
          Number(res.meta?.changes ?? 0),
          ctx.expiredSessionCount,
          "Expected exactly 16,000 expired sessions deleted",
        );
        assert.equal(
          Number(remaining.cnt),
          ctx.activeSessionCount,
          "Expected exactly 4,000 active sessions remaining",
        );
        return { planSummary: compactPlan(plan) };
      },
    },
    {
      id: 3,
      name: "plugin_kv.list(prefix) PK range & wildcard safety",
      async run(inst, ctx) {
        const kv = createPluginKvStore(inst.db, ctx.hotKvPluginId);
        const userRows = await kv.list("user:");
        const userEvent = inst.snapshot().events[0];
        const wildRows = await kv.list("a_b%");
        const maxRows = await kv.list("end\uFFFF");
        const tailRows = await kv.list("max\u{10FFFF}");
        const metrics = inst.snapshot();

        assert.ok(userEvent, "Expected query event for plugin_kv.list('user:')");
        assert.ok(!userEvent.sql.includes("LIKE"), "plugin_kv.list must not use LIKE");
        assert.ok(
          userEvent.sql.includes("key >= ? AND key < ?"),
          `Expected range predicate, got: ${userEvent.sql}`,
        );
        assert.ok(
          userEvent.plan.includes("sqlite_autoindex_plugin_kv_1") &&
            userEvent.plan.includes("key>?") &&
            userEvent.plan.includes("key<?"),
          `Expected composite PK range scan, got: ${userEvent.plan}`,
        );
        assert.deepEqual(
          userRows.map((r) => r.key),
          ctx.expectedUserPrefixKeys,
          "user: prefix must be strictly case-sensitive",
        );
        assert.deepEqual(
          wildRows.map((r) => r.key),
          ctx.expectedWildcardPrefixKeys,
          "a_b% prefix must not treat % or _ as wildcards",
        );
        assert.deepEqual(
          maxRows.map((r) => r.key),
          ["end\uFFFFx"],
          "U+FFFF upper bound must match exactly",
        );
        assert.deepEqual(
          tailRows.map((r) => r.key),
          ["max\u{10FFFF}tail"],
          "U+10FFFF prefix must match exactly",
        );
        assert.equal(metrics.rtts, 4, `Expected 4 RTTs across 4 list() calls, got ${metrics.rtts}`);
        return { planSummary: compactPlan(userEvent.plan) };
      },
    },
    {
      id: 4,
      name: "plugin_tables PK seek, cache & UNIQUE(table_name)",
      async run(inst, ctx) {
        const driver = new EdgeD1Driver(inst.db);
        driver.invalidateTableOwnershipCache();

        const coldOwned = await driver.isTableOwnedBy(ctx.ownedTablePluginId, ctx.ownedTableName);
        const coldMetrics = inst.snapshot();
        const warmOwned = await driver.isTableOwnedBy(ctx.ownedTablePluginId, ctx.ownedTableName);
        const warmMetrics = inst.snapshot();
        const wrongOwner = await driver.isTableOwnedBy(ctx.otherTablePluginId, ctx.ownedTableName);

        assert.equal(coldOwned, true);
        assert.equal(
          coldMetrics.rtts,
          1,
          `Expected 1 RTT on cold ownership check, got ${coldMetrics.rtts}`,
        );
        assert.equal(warmOwned, true);
        assert.equal(warmMetrics.rtts, 1, "Warm ownership check must hit cache (0 extra RTT)");
        assert.equal(wrongOwner, false);

        const uniquePlan = inst.explain(
          "SELECT plugin_id FROM plugin_tables WHERE table_name = ? LIMIT 1",
          [ctx.ownedTableName],
        );
        assert.ok(
          uniquePlan.includes("plugin_tables_table_name_unique"),
          `Expected plugin_tables_table_name_unique, got: ${uniquePlan}`,
        );
        let duplicateRejected = false;
        try {
          inst.sqlite
            .prepare("INSERT INTO plugin_tables (plugin_id, table_name) VALUES (?, ?)")
            .run(ctx.otherTablePluginId, ctx.ownedTableName);
        } catch (err) {
          duplicateRejected = /UNIQUE/i.test(String(err));
        }
        assert.equal(
          duplicateRejected,
          true,
          "Duplicate table_name across plugins must fail UNIQUE",
        );

        const pkPlan = coldMetrics.events[0]?.plan ?? "";
        // SQLite chooses either the covering composite PK or the single-column UNIQUE index
        // (both O(log N) <=1-row equality seeks; note: unique index does 1 extra row lookup for plugin_id).
        assert.ok(
          pkPlan.includes("sqlite_autoindex_plugin_tables_1") ||
            pkPlan.includes("plugin_tables_table_name_unique"),
          `Expected O(log N) unique/PK seek for isTableOwnedBy, got: ${pkPlan}`,
        );
        return { planSummary: compactPlan(`${pkPlan}; ${uniquePlan}`) };
      },
    },
    {
      id: 5,
      name: "admin-bootstrap batch (SITE_SQL + d1_migrations)",
      async run(inst) {
        const app = new Router<ServerEnv>();
        app.use("*", async (c, next) => {
          c.set("rawDb", inst.db);
          c.set("user", {
            id: 1,
            username: "user_1",
            displayName: "Admin",
            role: "admin",
            status: "active",
          } as never);
          await next();
        });
        app.get("/v1/admin/bootstrap", createAdminBootstrapHandler());

        const res = await app.fetch(new Request("https://example.test/v1/admin/bootstrap"), {
          DB: inst.db,
        } as unknown as RinEnv);
        const metrics = inst.snapshot();
        const body = (await res.json()) as {
          initialized: boolean;
          pendingMigrations?: { count: number };
        };

        assert.equal(res.status, 200);
        assert.equal(body.initialized, true);
        assert.equal(body.pendingMigrations?.count, 0, "All bundled migrations should be applied");
        assert.equal(metrics.rtts, 1, `Expected 1 batched RTT, got ${metrics.rtts}`);
        assert.equal(metrics.batches, 1, `Expected 1 batch call, got ${metrics.batches}`);
        assert.ok(
          metrics.events[0]?.sql.includes("is_public = 1") &&
            metrics.events[0]?.sql.includes("d1_migrations"),
          "Bootstrap batch must combine SITE_SQL and d1_migrations",
        );
        assert.ok(
          metrics.wireBytes < 65_536,
          `Expected <64KB wire payload, got ${metrics.wireBytes}`,
        );
        return { planSummary: compactPlan(metrics.events[0]?.plan ?? "") };
      },
    },
    {
      id: 6,
      name: "collectOrphanPluginData & plugin_kv GROUP BY",
      async run(inst, ctx) {
        const [settingsRes, migRes, tblRes, masterRes, kvRes] = await inst.db.batch([
          inst.db
            .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?, ?)")
            .bind(
              SETTING_KEYS.MODULES_STATES,
              SETTING_KEYS.PLUGIN_CONFIGS,
              SETTING_KEYS.THEME_ACTIVE,
            ),
          inst.db.prepare("SELECT name FROM d1_migrations ORDER BY id ASC"),
          inst.db.prepare(
            "SELECT plugin_id, table_name FROM plugin_tables ORDER BY table_name ASC",
          ),
          inst.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC"),
          inst.db.prepare("SELECT plugin_id, COUNT(*) AS cnt FROM plugin_kv GROUP BY plugin_id"),
        ]);
        const groupPlan = inst.explain(
          "SELECT plugin_id, COUNT(*) AS cnt FROM plugin_kv GROUP BY plugin_id",
        );
        assert.ok(
          groupPlan.includes("COVERING INDEX sqlite_autoindex_plugin_kv_1"),
          `Expected covering PK scan for GROUP BY plugin_id, got: ${groupPlan}`,
        );

        const settingsMap = new Map(
          ((settingsRes?.results ?? []) as Array<{ key: string; value_json: string }>).map((r) => [
            r.key,
            r.value_json,
          ]),
        );
        const configsMap = JSON.parse(
          settingsMap.get(SETTING_KEYS.PLUGIN_CONFIGS) ?? "{}",
        ) as Record<string, Record<string, unknown>>;
        const kvRows = (kvRes?.results ?? []) as Array<{ plugin_id: string; cnt: number }>;
        const knownIds = new Set<string>(["active-plugin", "notifications"]);
        for (let i = 1; i <= 50; i++) knownIds.add(`plugin-${String(i).padStart(2, "0")}`);

        const preOrphanRtts = inst.snapshot().rtts;
        const orphans = await collectOrphanPluginData({
          rawDb: inst.db,
          knownIds,
          configsMap,
          registeredTableRows: (tblRes?.results ?? []) as Array<{
            plugin_id: string;
            table_name: string;
          }>,
          sqliteTables: ((masterRes?.results ?? []) as Array<{ name: string }>).map((r) => r.name),
          pluginKvPluginIds: kvRows.map((r) => r.plugin_id),
          pluginKvCounts: new Map(kvRows.map((r) => [r.plugin_id, Number(r.cnt)])),
          appliedMigrationNames: ((migRes?.results ?? []) as Array<{ name: string }>).map(
            (r) => r.name,
          ),
        });
        const metrics = inst.snapshot();

        assert.equal(preOrphanRtts, 1, "Preload batch must take exactly 1 RTT");
        assert.equal(metrics.rtts, 1, "collectOrphanPluginData must execute 0 extra RTTs");
        assert.deepEqual(orphans, [
          {
            pluginId: "orphan-alpha",
            tables: ["plugin_orphan_alpha_data"],
            kvCount: ctx.orphanKvCounts["orphan-alpha"],
            hasConfig: true,
            migrationCount: 2,
          },
          {
            pluginId: "orphan-beta",
            tables: [],
            kvCount: ctx.orphanKvCounts["orphan-beta"],
            hasConfig: false,
            migrationCount: 0,
          },
        ]);
        return { planSummary: compactPlan(groupPlan) };
      },
    },
    {
      id: 7,
      name: "notifications batch, hoist & atomic toggle",
      async run(inst) {
        const idxRows = inst.sqlite
          .query("SELECT name FROM sqlite_master WHERE type = 'index'")
          .all() as Array<{ name: string }>;
        const idxNames = new Set(idxRows.map((r) => r.name));
        assert.equal(
          idxNames.has("notification_channels_provider_idx"),
          false,
          "notification_channels_provider_idx must be dropped",
        );
        assert.equal(
          idxNames.has("notification_channels_enabled_idx"),
          true,
          "notification_channels_enabled_idx must exist",
        );

        const chPlan = inst.explain(
          "SELECT id, name, provider_id, enabled, events_json, config_json, templates_json, last_status, last_error, last_sent_at, created_at, updated_at FROM notification_channels WHERE enabled = 1 ORDER BY id ASC",
        );
        assert.ok(
          chPlan.includes("notification_channels_enabled_idx"),
          `Expected notification_channels_enabled_idx, got: ${chPlan}`,
        );

        const seenSiteNames: string[] = [];
        const notifier: NotifierService = {
          notify: async () => {},
          enqueue: async () => {},
          listEvents: () => [{ id: "comment.replied", name: "Reply", audience: "recipient" }],
          listProviders: () => [
            {
              id: "stress-email-primary",
              name: "Primary",
              category: "email",
              configSchema: [],
              send: async (pCtx) => {
                seenSiteNames.push(pCtx.siteName);
                return { ok: false, error: "E_RECIPIENT_PLAN_RESTRICTED" };
              },
            },
            {
              id: "stress-email-backup",
              name: "Backup",
              category: "email",
              configSchema: [],
              send: async (pCtx) => {
                seenSiteNames.push(pCtx.siteName);
                return { ok: true };
              },
            },
          ],
        };

        await dispatchNotificationEvent(
          inst.db,
          { DB: inst.db, SITE_ORIGIN: "https://stress.example" } as unknown as RinEnv,
          notifier,
          "comment.replied",
          { recipientEmail: "reader@example.test" },
        );
        const dispatchMetrics = inst.snapshot();
        assert.deepEqual(seenSiteNames, ["StressRin", "StressRin"]);
        const loadBatches = dispatchMetrics.events.filter(
          (e) =>
            e.kind === "batch" &&
            e.sql.includes("notification_channels") &&
            e.sql.includes("site_settings"),
        );
        assert.equal(
          loadBatches.length,
          1,
          "Dispatcher must batch channels + site_settings in 1 RTT",
        );
        assert.equal(
          dispatchMetrics.events.filter(
            (e) => e.kind !== "batch" && e.sql.includes("site_settings"),
          ).length,
          0,
          "siteMeta must be hoisted (0 standalone site_settings queries)",
        );

        const app = new Router();
        app.onError((err, c) => {
          if (err instanceof AppError) {
            return c.json({ error: { code: err.code, message: err.message } }, err.status);
          }
          return c.json({ error: { code: "INTERNAL", message: String(err) } }, 500);
        });
        app.use("*", async (c, next) => {
          c.set("rawDb" as never, inst.db as never);
          c.set("user" as never, { id: 1, role: "admin" } as never);
          await next();
        });
        app.route("/notifications", createNotificationsRoutes(notifier) as never);

        inst.resetMetrics();
        const t1 = await app.fetch(
          new Request("https://example.test/notifications/channels/1/toggle", { method: "PATCH" }),
          { DB: inst.db },
        );
        const t1Metrics = inst.snapshot();
        assert.equal(t1.status, 200);
        assert.equal(((await t1.json()) as { item: { enabled: boolean } }).item.enabled, false);
        assert.equal(t1Metrics.rtts, 1, "Atomic toggle must take exactly 1 RTT");
        assert.ok(t1Metrics.events[0]?.sql.includes("CASE WHEN enabled = 1 THEN 0 ELSE 1 END"));

        inst.resetMetrics();
        const t2 = await app.fetch(
          new Request("https://example.test/notifications/channels/1/toggle", { method: "PATCH" }),
          { DB: inst.db },
        );
        const t2Metrics = inst.snapshot();
        assert.equal(t2.status, 200);
        assert.equal(((await t2.json()) as { item: { enabled: boolean } }).item.enabled, true);
        assert.equal(t2Metrics.rtts, 1, "Atomic toggle back must take exactly 1 RTT");

        return {
          planSummary: compactPlan(chPlan),
          rttsOverride: loadBatches.length,
          queriesOverride: 2,
        };
      },
    },
    {
      id: 8,
      name: "HEAD /blob/_site/* omits 500KB data_base64",
      async run(inst, ctx) {
        invalidateMetaSettingCaches();
        const res = await serveBlobKey(
          ctx.largeAssetKey,
          "HEAD",
          { DB: inst.db } as unknown as ServerEnv["Bindings"],
          undefined,
          null,
        );
        const metrics = inst.snapshot();
        assert.equal(res?.status, 200);
        assert.equal(res?.headers.get("content-length"), String(ctx.largeAssetRawBytes));
        assert.equal(metrics.rtts, 1, `Expected 1 RTT, got ${metrics.rtts}`);
        assert.ok(
          metrics.events[0]?.sql.includes("SELECT content_type, size_bytes FROM site_assets"),
          `Expected projection query, got: ${metrics.events[0]?.sql}`,
        );
        assert.ok(
          !metrics.events[0]?.sql.includes("data_base64"),
          "HEAD query must not select data_base64",
        );
        assert.equal(
          metrics.returnedColumns.includes("data_base64"),
          false,
          "0 bytes of data_base64 must be transferred",
        );
        assert.ok(
          metrics.wireBytes < 256,
          `Expected <256B wire payload instead of ~${ctx.largeAssetBase64Bytes}B, got ${metrics.wireBytes}`,
        );
        return { planSummary: compactPlan(metrics.events[0]?.plan ?? "") };
      },
    },
    {
      id: 9,
      name: "mcp-fast PAT lookup, warm cache & neg-cache skip",
      async run(inst, ctx) {
        invalidateMcpFastAuthCache();
        setWorkerAppConfig({
          aotDispatch: {
            resolveRoutePluginIds: () => ["mcp"],
            eventSubscribers: {},
            cronPluginIds: [],
            queuePluginIds: [],
          },
        } as never);

        const makeReq = (tok: string) =>
          new Request("https://example.test/mcp", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${tok}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
          });

        const patPlan = inst.explain(
          "SELECT t.id AS token_id, t.expires_at, u.role, u.status FROM api_tokens t INNER JOIN users u ON t.user_id = u.id WHERE t.token_hash = ? LIMIT 1",
          ["dummy"],
        );
        assert.ok(
          patPlan.includes("api_tokens_hash_unique"),
          `Expected api_tokens_hash_unique, got: ${patPlan}`,
        );

        // Cold valid call (1 auth batch + 1 throttled last_used_at update)
        const coldRes = await handleMcpFastRequest(makeReq(ctx.validMcpPat), {
          DB: inst.db,
        } as unknown as RinEnv);
        const coldMetrics = inst.snapshot();
        assert.equal(coldRes.status, 200);
        assert.equal(coldMetrics.batches, 1, "Cold valid call must run 1 auth batch");

        // Warm valid call (0 RTT)
        inst.resetMetrics();
        const warmRes = await handleMcpFastRequest(makeReq(ctx.validMcpPat), {
          DB: inst.db,
        } as unknown as RinEnv);
        const warmMetrics = inst.snapshot();
        assert.equal(warmRes.status, 200);
        assert.equal(
          warmMetrics.rtts,
          0,
          `Warm cached PAT hit must take 0 RTT, got ${warmMetrics.rtts}`,
        );

        // Invalid token must NEVER be cached (2 calls -> 2 batch reads)
        inst.resetMetrics();
        const bad1 = await handleMcpFastRequest(makeReq(ctx.invalidMcpPat), {
          DB: inst.db,
        } as unknown as RinEnv);
        const bad2 = await handleMcpFastRequest(makeReq(ctx.invalidMcpPat), {
          DB: inst.db,
        } as unknown as RinEnv);
        const badMetrics = inst.snapshot();
        assert.equal(bad1.status, 401);
        assert.equal(bad2.status, 401);
        assert.equal(
          badMetrics.batches,
          2,
          "Invalid PAT must never be cached (expected 2 batches)",
        );

        return {
          planSummary: compactPlan(patPlan),
          rttsOverride: warmMetrics.rtts,
          queriesOverride: warmMetrics.queries,
          wireBytesOverride: warmMetrics.wireBytes,
        };
      },
    },
  ];
}

export async function runAllScenarios(
  inst: InstrumentedD1,
  ctx: SeedContext,
): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  for (const scenario of buildScenarios()) {
    inst.resetMetrics();
    const start = performance.now();
    try {
      const outcome = await scenario.run(inst, ctx);
      const latencyMs = performance.now() - start;
      const metrics = inst.snapshot();
      assert.ok(
        latencyMs < MAX_SCENARIO_MS,
        `Scenario ${scenario.id} exceeded ${MAX_SCENARIO_MS}ms budget (${latencyMs.toFixed(2)}ms)`,
      );
      results.push({
        id: scenario.id,
        name: scenario.name,
        latencyMs,
        rtts: outcome.rttsOverride ?? metrics.rtts,
        queries: outcome.queriesOverride ?? metrics.queries,
        wireBytes: outcome.wireBytesOverride ?? metrics.wireBytes,
        planSummary: outcome.planSummary,
        passed: true,
      });
    } catch (err) {
      const latencyMs = performance.now() - start;
      const metrics = inst.snapshot();
      results.push({
        id: scenario.id,
        name: scenario.name,
        latencyMs,
        rtts: metrics.rtts,
        queries: metrics.queries,
        wireBytes: metrics.wireBytes,
        planSummary: compactPlan(metrics.events[0]?.plan ?? ""),
        passed: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return results;
}

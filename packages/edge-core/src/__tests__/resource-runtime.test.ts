import { describe, expect, it } from "bun:test";
import { PROTECTED_HOST_TABLES } from "@openrin/contracts";
import { EdgeD1Driver } from "../drivers/d1-driver.ts";
import { assertOwnedD1Table, SENSITIVE_TABLES } from "../resources/resource-d1.ts";
import { ResourceRuntimeService } from "../resources/resource-runtime.ts";
import { createTestEdgeD1 } from "./test-helpers.ts";

describe("ResourceRuntimeService (admin.registerResource)", () => {
  it("performs safe D1-table CRUD, batch actions with tag invalidation, and rejects unowned/core tables", async () => {
    const { sqlite, db } = createTestEdgeD1();
    const d1 = new EdgeD1Driver(db);
    sqlite.exec(`
      CREATE TABLE gb_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        author TEXT NOT NULL,
        content TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending'
      );
    `);
    await d1.registerTable("gb", "gb_messages");

    const invalidated: string[] = [];
    const runtime = new ResourceRuntimeService();
    const dispose = runtime.register("gb", {
      id: "messages",
      label: "Messages",
      permission: "site:manage",
      source: { kind: "d1-table", table: "gb_messages" },
      columns: [
        { key: "author", label: "Author", searchable: true },
        { key: "content", label: "Content", searchable: true },
        { key: "status", label: "Status", type: "badge" },
      ],
      filters: [
        {
          key: "status",
          label: "Status",
          options: [
            { label: "Pending", value: "pending" },
            { label: "Approved", value: "approved" },
          ],
        },
      ],
      form: {
        fields: [
          { key: "author", label: "Author", type: "string", required: true },
          { key: "content", label: "Content", type: "textarea", required: true },
          { key: "status", label: "Status", type: "string", defaultValue: "pending" },
        ],
      },
      actions: [
        {
          id: "approve",
          label: "Approve",
          scope: "both",
          invalidateTags: ["gb:list"],
          async handler({ ids, db: driver }) {
            for (const id of ids) {
              await driver.exec("UPDATE gb_messages SET status = 'approved' WHERE id = ?", [id]);
            }
            return { updated: ids.length };
          },
        },
      ],
      invalidateTags: ["gb:list"],
    });

    const app = runtime.createRouter({
      getDb: () => d1,
      onInvalidateTags(tags) {
        invalidated.push(...tags);
      },
    });

    // Manifest check
    const manRes = await app.request("/manifest");
    const manJson = (await manRes.json()) as { resources: Array<{ id: string }> };
    expect(manJson.resources.map((r) => r.id)).toEqual(["messages"]);

    // Create
    const createRes = await app.request("/gb/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ author: "Alice", content: "Hello!" }),
    });
    expect(createRes.status).toBe(201);
    expect(invalidated).toEqual(["gb:list"]);

    // List + search
    const listRes = await app.request("/gb/messages?q=Alice");
    const listJson = (await listRes.json()) as {
      items: Array<{ id: number; status: string }>;
      total: number;
    };
    expect(listJson.total).toBe(1);
    expect(listJson.items[0]?.status).toBe("pending");

    // Batch approve action
    const actRes = await app.request("/gb/messages/actions/approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [String(listJson.items[0]!.id)] }),
    });
    expect(actRes.status).toBe(200);
    expect(invalidated).toEqual(["gb:list", "gb:list"]);

    // Unowned table protection
    runtime.register("evil", {
      id: "leak",
      label: "Leak",
      permission: "site:manage",
      source: { kind: "d1-table", table: "gb_messages" },
      columns: [{ key: "author", label: "Author" }],
    });
    const leakRes = await app.request("/evil/leak");
    expect(leakRes.status).toBe(500);

    dispose();
    expect(runtime.getManifest().some((r) => r.pluginId === "gb")).toBe(false);
  });

  it("preserves i18n, confirmI18n, and column presentation metadata in getManifest()", () => {
    const runtime = new ResourceRuntimeService();
    runtime.register("monitors", {
      id: "checks",
      label: "Checks",
      i18n: { "zh-CN": "监控项", en: "Checks" },
      permission: "site:manage",
      source: {
        kind: "adapter",
        async list() {
          return { items: [], total: 0 };
        },
      },
      columns: [
        {
          key: "name",
          label: "Name",
          i18n: { "zh-CN": "名称" },
          role: "title",
        },
        {
          key: "latency",
          label: "Latency",
          type: "number",
          role: "meta",
          suffix: "ms",
        },
        {
          key: "status",
          label: "Status",
          type: "badge",
          role: "badge",
          badgeLabels: { up: { "zh-CN": "正常", en: "Up" } },
          valueLabels: { up: "Up" },
        },
      ],
      filters: [
        {
          key: "status",
          label: "Status",
          i18n: { "zh-CN": "状态" },
          options: [{ label: "Up", value: "up", i18n: { "zh-CN": "正常" } }],
        },
      ],
      actions: [
        {
          id: "ping",
          label: "Run Check",
          i18n: { "zh-CN": "立即检测" },
          scope: "both",
          confirm: "Run check now?",
          confirmI18n: { "zh-CN": "确认立即执行检测？" },
          async handler() {
            return { updated: 1 };
          },
        },
      ],
    });

    const [manifest] = runtime.getManifest();
    expect(manifest?.i18n).toEqual({ "zh-CN": "监控项", en: "Checks" });
    expect(manifest?.columns[0]?.role).toBe("title");
    expect(manifest?.columns[1]?.suffix).toBe("ms");
    expect(manifest?.columns[2]?.badgeLabels).toEqual({ up: { "zh-CN": "正常", en: "Up" } });
    expect(manifest?.columns[2]?.valueLabels).toEqual({ up: "Up" });
    expect(manifest?.filters[0]?.i18n).toEqual({ "zh-CN": "状态" });
    expect(manifest?.filters[0]?.options[0]?.i18n).toEqual({ "zh-CN": "正常" });
    expect(manifest?.actions[0]?.i18n).toEqual({ "zh-CN": "立即检测" });
    expect(manifest?.actions[0]?.confirmI18n).toEqual({ "zh-CN": "确认立即执行检测？" });
  });

  it("deduplicates batch action ids and enforces default (200) and custom maxBatchIds", async () => {
    const { db } = createTestEdgeD1();
    const d1 = new EdgeD1Driver(db);
    const received: Record<string, readonly string[]> = {};
    const runtime = new ResourceRuntimeService();
    runtime.register("demo", {
      id: "items",
      label: "Items",
      permission: "site:manage",
      source: {
        kind: "adapter",
        async list() {
          return { items: [], total: 0 };
        },
      },
      columns: [{ key: "id", label: "ID" }],
      actions: [
        {
          id: "default-limit",
          label: "Default Limit",
          scope: "batch",
          async handler({ ids }) {
            received.default = ids;
            return { updated: ids.length };
          },
        },
        {
          id: "tight-limit",
          label: "Tight Limit",
          scope: "batch",
          maxBatchIds: 3,
          async handler({ ids }) {
            received.tight = ids;
            return { updated: ids.length };
          },
        },
      ],
    });

    const app = runtime.createRouter({ getDb: () => d1 });

    // Deduplicates ids before invoking handler
    const dedupRes = await app.request("/demo/items/actions/tight-limit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: ["1", "2", "1", " 2 ", "", "3"] }),
    });
    expect(dedupRes.status).toBe(200);
    expect(received.tight).toEqual(["1", "2", "3"]);

    // Rejects > custom maxBatchIds
    const overTightRes = await app.request("/demo/items/actions/tight-limit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: ["1", "2", "3", "4"] }),
    });
    expect(overTightRes.status).toBe(400);

    // Accepts exactly 200 unique ids on default action
    const ids200 = Array.from({ length: 200 }, (_, i) => String(i + 1));
    const ok200Res = await app.request("/demo/items/actions/default-limit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: ids200 }),
    });
    expect(ok200Res.status).toBe(200);
    expect(received.default).toHaveLength(200);

    // Rejects 201 unique ids on default action
    const over200Res = await app.request("/demo/items/actions/default-limit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [...ids200, "201"] }),
    });
    expect(over200Res.status).toBe(400);
  });

  it("enforces the unified PROTECTED_HOST_TABLES set and drops stale table names", async () => {
    expect([...SENSITIVE_TABLES].sort()).toEqual([...PROTECTED_HOST_TABLES].sort());
    for (const stale of [
      "kernel_settings",
      "static_pages",
      "static_tag_index",
      "static_revalidation_queue",
    ]) {
      expect(SENSITIVE_TABLES.has(stale)).toBe(false);
    }

    const { db } = createTestEdgeD1();
    const d1 = new EdgeD1Driver(db);
    for (const protectedName of PROTECTED_HOST_TABLES) {
      await d1.exec(
        "INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name, created_at) VALUES (?, ?, ?)",
        ["evil", protectedName, "2026-01-01T00:00:00.000Z"],
      );
      await expect(assertOwnedD1Table(d1, "evil", protectedName)).rejects.toThrow(/protected/);
    }
  });

  it("uses composite PK seek in isTableOwnedBy with bounded cache invalidation", async () => {
    const { db } = createTestEdgeD1();
    const seen: string[] = [];
    const origFirst = db.prepare.bind(db);
    const wrapped = {
      ...db,
      prepare: (sql: string) => {
        seen.push(sql);
        return origFirst(sql);
      },
    };
    const d1 = new EdgeD1Driver(wrapped);
    await d1.registerTable("notes", "notes_items");
    seen.length = 0;

    // Warm cache from registerTable -> 0 DB queries
    expect(await d1.isTableOwnedBy("notes", "notes_items")).toBe(true);
    expect(seen).toHaveLength(0);

    // After invalidation -> queries exact composite PK (plugin_id, table_name)
    d1.invalidateTableOwnershipCache("notes", "notes_items");
    expect(await d1.isTableOwnedBy("notes", "notes_items")).toBe(true);
    expect(seen).toEqual([
      "SELECT 1 FROM plugin_tables WHERE plugin_id = ? AND table_name = ? LIMIT 1",
    ]);

    // Subsequent call hits cache again
    seen.length = 0;
    expect(await d1.isTableOwnedBy("notes", "notes_items")).toBe(true);
    expect(seen).toHaveLength(0);
  });

  it("returns 400 Invalid JSON body on malformed JSON or non-object payload in POST/PATCH/action", async () => {
    const runtime = new ResourceRuntimeService();
    runtime.register("demo", {
      id: "items",
      label: "Items",
      permission: "site:manage",
      columns: [{ key: "name", label: "Name" }],
      form: { fields: [{ key: "name", label: "Name", type: "string" }] },
      actions: [
        {
          id: "ping",
          label: "Ping",
          scope: "batch",
          handler: async () => ({}),
        },
      ],
      source: {
        kind: "adapter",
        list: async () => ({ items: [], total: 0 }),
        create: async (data) => data,
        update: async (_id, data) => data,
      },
    });
    const app = runtime.createRouter({ getDb: () => ({}) as EdgeD1Driver });

    for (const [path, method] of [
      ["/demo/items", "POST"],
      ["/demo/items/1", "PATCH"],
      ["/demo/items/actions/ping", "POST"],
    ] as const) {
      const badJsonRes = await app.request(path, {
        method,
        headers: { "content-type": "application/json" },
        body: "{not-json",
      });
      expect(badJsonRes.status).toBe(400);
      expect(await badJsonRes.json()).toEqual({ error: "Invalid JSON body" });

      const arrayRes = await app.request(path, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify([1, 2, 3]),
      });
      expect(arrayRes.status).toBe(400);
      expect(await arrayRes.json()).toEqual({ error: "Invalid JSON body" });
    }
  });
});

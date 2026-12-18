import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseStartArgs, startSelfHostedServer } from "../commands/start.ts";
import { matchesCronExpression, startCronScheduler } from "../self-host/cron-scheduler.ts";
import { createLocalAssetsFetcher } from "../self-host/local-assets.ts";
import { createLocalTaskQueue } from "../self-host/local-queue.ts";
import { createLocalR2Bucket } from "../self-host/local-r2.ts";
import { createSqliteD1Database } from "../self-host/sqlite-d1.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("SqliteD1Database adapter", () => {
  test("supports CRUD, parameter normalization, raw(), RETURNING, batch() rollback, exec(), and withSession()", async () => {
    const dir = makeTempDir("rin-d1-");
    const db = createSqliteD1Database(join(dir, "test.sqlite"));
    try {
      const execRes = await db.exec(`
        CREATE TABLE items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          active INTEGER NOT NULL,
          note TEXT
        );
        CREATE INDEX idx_items_name ON items (name);
      `);
      expect(execRes.count).toBe(2);

      const ins = await db
        .prepare("INSERT INTO items (name, active, note) VALUES (?, ?, ?)")
        .bind("alpha", true, undefined)
        .run();
      expect(ins.success).toBe(true);
      expect(ins.meta.changes).toBe(1);
      expect(ins.meta.last_row_id).toBe(1);

      const ret = await db
        .prepare("INSERT INTO items (name, active, note) VALUES (?, ?, ?) RETURNING id, name")
        .bind("beta", false, "hello")
        .first<{ id: number; name: string }>();
      expect(ret).toEqual({ id: 2, name: "beta" });

      const activeCol = await db
        .prepare("SELECT active FROM items WHERE name = ?")
        .bind("alpha")
        .first<number>("active");
      expect(activeCol).toBe(1);

      const noteCol = await db
        .prepare("SELECT note FROM items WHERE name = ?")
        .bind("alpha")
        .first<string | null>("note");
      expect(noteCol).toBeNull();

      const rawWithCols = await db
        .prepare("SELECT id, name FROM items ORDER BY id ASC")
        .raw({ columnNames: true });
      expect(rawWithCols).toEqual([
        ["id", "name"],
        [1, "alpha"],
        [2, "beta"],
      ]);

      // Transactional batch: second statement fails (NOT NULL violation), so first rolls back
      await expect(
        db.batch([
          db.prepare("INSERT INTO items (name, active) VALUES (?, ?)").bind("gamma", 1),
          db.prepare("INSERT INTO items (name, active) VALUES (?, ?)").bind(null, 1),
        ]),
      ).rejects.toThrow();

      const allAfterRollback = await db
        .prepare("SELECT name FROM items ORDER BY id ASC")
        .all<{ name: string }>();
      expect(allAfterRollback.results.map((r) => r.name)).toEqual(["alpha", "beta"]);

      // Session adapter tracks bookmark changes
      const session = db.withSession();
      const bm1 = session.getBookmark();
      expect(bm1).toBeTruthy();
      await session.batch([
        session.prepare("INSERT INTO items (name, active) VALUES (?, ?)").bind("delta", 1),
      ]);
      const bm2 = session.getBookmark();
      expect(bm2).not.toBe(bm1);
    } finally {
      db.close();
    }
  });
});

describe("LocalR2Bucket adapter", () => {
  test("supports put/get/head, conditional onlyIf lock, list pagination, delete, multipart, and traversal guard", async () => {
    const dir = makeTempDir("rin-r2-");
    const bucket = createLocalR2Bucket(dir);

    const putObj = await bucket.put("uploads/hello.txt", "Hello R2", {
      httpMetadata: { contentType: "text/plain", cacheControl: "public, max-age=60" },
      customMetadata: { author: "alice" },
    });
    expect(putObj).not.toBeNull();
    expect(putObj!.size).toBe(8);

    const headObj = await bucket.head("uploads/hello.txt");
    expect(headObj?.etag).toBe(putObj!.etag);
    expect(headObj?.customMetadata?.author).toBe("alice");

    const got = await bucket.get("uploads/hello.txt");
    expect(got).not.toBeNull();
    expect(await (got as R2ObjectBody).text()).toBe("Hello R2");
    const headers = new Headers();
    got!.writeHttpMetadata(headers);
    expect(headers.get("content-type")).toBe("text/plain");
    expect(headers.get("cache-control")).toBe("public, max-age=60");

    // Conditional lock (used by r2-mirror)
    const lock1 = await bucket.put("_locks/sync.lock", "owner-1", {
      onlyIf: { etagDoesNotMatch: "*" },
    });
    expect(lock1).not.toBeNull();
    const lock2 = await bucket.put("_locks/sync.lock", "owner-2", {
      onlyIf: { etagDoesNotMatch: "*" },
    });
    expect(lock2).toBeNull();
    await bucket.delete("_locks/sync.lock");
    const lock3 = await bucket.put("_locks/sync.lock", "owner-3", {
      onlyIf: { etagDoesNotMatch: "*" },
    });
    expect(lock3).not.toBeNull();

    // Pagination + prefix listing
    await bucket.put("pages/a.html", "a");
    await bucket.put("pages/b.html", "b");
    await bucket.put("pages/c.html", "c");
    const page1 = await bucket.list({ prefix: "pages/", limit: 2 });
    expect(page1.objects.map((o) => o.key)).toEqual(["pages/a.html", "pages/b.html"]);
    expect(page1.truncated).toBe(true);
    if (!page1.truncated) throw new Error("Expected truncated R2 list result");
    expect(page1.cursor).toBeTruthy();

    const page2 = await bucket.list({ prefix: "pages/", limit: 2, cursor: page1.cursor });
    expect(page2.objects.map((o) => o.key)).toEqual(["pages/c.html"]);
    expect(page2.truncated).toBe(false);

    // Multipart upload
    const mp = await bucket.createMultipartUpload("uploads/multi.bin");
    const p1 = await mp.uploadPart(1, "part1-");
    const p2 = await mp.uploadPart(2, "part2");
    await mp.complete([p1, p2]);
    const mpObj = (await bucket.get("uploads/multi.bin")) as R2ObjectBody;
    expect(await mpObj.text()).toBe("part1-part2");

    // Bulk delete
    await bucket.delete(["pages/a.html", "pages/b.html"]);
    expect(await bucket.head("pages/a.html")).toBeNull();
    expect(await bucket.head("pages/c.html")).not.toBeNull();

    // Path traversal rejected
    await expect(bucket.put("../escape.txt", "nope")).rejects.toThrow(/Invalid R2 object key/);
    await expect(bucket.get("uploads/../../escape.txt")).rejects.toThrow(/Invalid R2 object key/);
  });
});

describe("LocalTaskQueue adapter", () => {
  test("executes messages sequentially (batch size 1) and retries failed tasks with backoff", async () => {
    const log: string[] = [];
    let flakyCount = 0;

    const queue = createLocalTaskQueue<{ name: string }>(
      async (batch) => {
        expect(batch.messages.length).toBe(1);
        const msg = batch.messages[0]!;
        log.push(`${msg.body.name}#${msg.attempts}`);
        if (msg.body.name === "flaky" && flakyCount < 2) {
          flakyCount += 1;
          msg.retry();
          return;
        }
        msg.ack();
      },
      { maxRetries: 3, baseBackoffMs: 5 },
    );

    await queue.sendBatch([{ body: { name: "first" } }, { body: { name: "flaky" } }]);
    await queue.send({ name: "last" });
    await queue.drain();
    queue.stop();

    expect(log).toEqual(["first#1", "flaky#1", "last#1", "flaky#2", "flaky#3"]);
  });
});

describe("LocalAssetsFetcher adapter", () => {
  test("serves static files with MIME, ETag, 304, index.html fallback, and traversal protection", async () => {
    const dir = makeTempDir("rin-assets-");
    mkdirSync(join(dir, "assets"), { recursive: true });
    mkdirSync(join(dir, "admin"), { recursive: true });
    writeFileSync(join(dir, "assets/app.js"), "console.log('hi');", "utf8");
    writeFileSync(join(dir, "admin/index.html"), "<!doctype html><h1>Admin</h1>", "utf8");

    const assets = createLocalAssetsFetcher(dir);

    const jsRes = await assets.fetch(new Request("http://localhost/assets/app.js"));
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toContain("application/javascript");
    expect(jsRes.headers.get("cache-control")).toContain("immutable");
    const etag = jsRes.headers.get("etag")!;
    expect(etag).toBeTruthy();

    const notMod = await assets.fetch(
      new Request("http://localhost/assets/app.js", { headers: { "If-None-Match": etag } }),
    );
    expect(notMod.status).toBe(304);

    const adminRes = await assets.fetch(new Request("http://localhost/admin/"));
    expect(adminRes.status).toBe(200);
    expect(adminRes.headers.get("content-type")).toContain("text/html");
    expect(await adminRes.text()).toContain("<h1>Admin</h1>");

    const headRes = await assets.fetch(new Request("http://localhost/admin/", { method: "HEAD" }));
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe("");

    const missing = await assets.fetch(new Request("http://localhost/assets/nope.js"));
    expect(missing.status).toBe(404);

    const traversal = await assets.fetch(new Request("http://localhost/%2e%2e/package.json"));
    expect(traversal.status).toBe(404);
  });
});

describe("CronScheduler", () => {
  test("matches 5-field UTC cron expressions accurately", () => {
    const d = new Date("2026-12-20T03:15:00.000Z"); // Sunday (0), Dec (12), 20th, 03:15
    expect(matchesCronExpression("*/15 * * * *", d)).toBe(true);
    expect(matchesCronExpression("15 3 20 12 0", d)).toBe(true);
    expect(matchesCronExpression("15 3 * * 7", d)).toBe(true);
    expect(matchesCronExpression("10-20/5 1-5 * * *", d)).toBe(true);
    expect(matchesCronExpression("0,30 * * * *", d)).toBe(false);
    expect(matchesCronExpression("15 4 * * *", d)).toBe(false);
  });

  test("fires on matching minute once and stops cleanly", async () => {
    const fired: string[] = [];
    const fixedTs = Date.parse("2026-12-20T03:15:10.000Z");
    const handle = startCronScheduler(
      ["*/15 * * * *"],
      (ev) => {
        fired.push(ev.cron);
      },
      { intervalMs: 15, now: () => fixedTs },
    );
    await new Promise((r) => setTimeout(r, 60));
    handle.stop();
    expect(fired).toEqual(["*/15 * * * *"]);
  });
});

describe("startSelfHostedServer end-to-end", () => {
  test("parses CLI start flags", () => {
    expect(
      parseStartArgs(["--port", "8080", "--host=127.0.0.1", "--data-dir", "./var", "--build"]),
    ).toEqual({
      port: 8080,
      host: "127.0.0.1",
      dataDir: "./var",
      build: true,
    });
  });

  test("boots a mock Worker over HTTP with SQLite D1, auto-migrations, local R2, queue, and assets", async () => {
    const dir = makeTempDir("rin-start-e2e-");
    const assetsDir = join(dir, "client");
    mkdirSync(join(assetsDir, "assets"), { recursive: true });
    writeFileSync(join(assetsDir, "assets/main.js"), "export const ok = true;", "utf8");

    const workerFile = join(dir, "mock-worker.js");
    writeFileSync(
      workerFile,
      `
const handledTasks = [];
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      const migs = await env.DB.prepare("SELECT name FROM d1_migrations ORDER BY name ASC").all();
      return Response.json({ ok: true, migrations: migs.results.map((r) => r.name) });
    }
    if (url.pathname === "/r2" && request.method === "POST") {
      const body = await request.text();
      await env.BUCKET.put("test/file.txt", body, { httpMetadata: { contentType: "text/plain" } });
      const obj = await env.BUCKET.get("test/file.txt");
      return new Response(await obj.text(), { headers: { "Content-Type": "text/plain" } });
    }
    if (url.pathname === "/enqueue" && request.method === "POST") {
      const payload = await request.json();
      await env.TASK_QUEUE.send(payload);
      return Response.json({ queued: true });
    }
    if (url.pathname === "/tasks") {
      return Response.json({ tasks: handledTasks });
    }
    if (url.pathname.startsWith("/assets/")) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not Found", { status: 404 });
  },
  async queue(batch) {
    for (const msg of batch.messages) {
      handledTasks.push(msg.body);
      msg.ack();
    }
  },
};
`,
      "utf8",
    );

    const handle = await startSelfHostedServer(dir, {
      host: "127.0.0.1",
      port: 0,
      dataDir: join(dir, "data"),
      workerModulePath: workerFile,
      assetsDir,
      silent: true,
      installSignalHandlers: false,
    });

    try {
      // 1. D1 + auto-migrations
      const healthRes = await fetch(`${handle.url}/health`);
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as { ok: boolean; migrations: string[] };
      expect(health.ok).toBe(true);
      expect(health.migrations).toContain("0000_kernel.sql");

      // 2. Local R2 BUCKET roundtrip
      const r2Res = await fetch(`${handle.url}/r2`, { method: "POST", body: "stored-on-disk" });
      expect(r2Res.status).toBe(200);
      expect(await r2Res.text()).toBe("stored-on-disk");

      // 3. Static ASSETS
      const assetRes = await fetch(`${handle.url}/assets/main.js`);
      expect(assetRes.status).toBe(200);
      expect(await assetRes.text()).toContain("export const ok = true;");

      // 4. Local TASK_QUEUE async execution
      const enqRes = await fetch(`${handle.url}/enqueue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "ping", n: 42 }),
      });
      expect(enqRes.status).toBe(200);

      await new Promise((r) => setTimeout(r, 30));
      const tasksRes = await fetch(`${handle.url}/tasks`);
      const tasksJson = (await tasksRes.json()) as { tasks: Array<{ type: string; n: number }> };
      expect(tasksJson.tasks).toEqual([{ type: "ping", n: 42 }]);
    } finally {
      await handle.stop();
    }
  });
});

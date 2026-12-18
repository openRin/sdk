import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSelfHostedServer } from "../commands/start.ts";
import {
  matchesCronExpression,
  parseCronExpression,
  startCronScheduler,
} from "../self-host/cron-scheduler.ts";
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

describe("SqliteD1Database edge cases & hygiene", () => {
  test("treats WITH...SELECT as read-only, tracks RETURNING meta, rolls back bookmark, and checkpoints on idempotent close", async () => {
    const dir = makeTempDir("rin-d1-edge-");
    const dbPath = join(dir, "edge.sqlite");
    const db = createSqliteD1Database(dbPath);
    try {
      await db.exec("CREATE TABLE kv (id INTEGER PRIMARY KEY AUTOINCREMENT, k TEXT NOT NULL);");
      const ret = await db
        .prepare("INSERT INTO kv (k) VALUES (?) RETURNING id, k")
        .bind("one")
        .all<{ id: number; k: string }>();
      expect(ret.results).toEqual([{ id: 1, k: "one" }]);
      expect(ret.meta.changes).toBe(1);
      expect(ret.meta.last_row_id).toBe(1);

      const session = db.withSession();
      const bmBeforeCte = session.getBookmark();
      const cte = await db
        .prepare("WITH src AS (SELECT id, k FROM kv) SELECT id, k FROM src")
        .all<{ id: number; k: string }>();
      expect(cte.results).toEqual([{ id: 1, k: "one" }]);
      expect(cte.meta.changed_db).toBe(false);
      expect(cte.meta.rows_written).toBe(0);
      expect(session.getBookmark()).toBe(bmBeforeCte);

      await expect(
        db.batch([
          db.prepare("INSERT INTO kv (k) VALUES (?)").bind("two"),
          db.prepare("INSERT INTO kv (k) VALUES (?)").bind(null),
        ]),
      ).rejects.toThrow();
      expect(session.getBookmark()).toBe(bmBeforeCte);

      await expect(db.prepare("SELECT k FROM kv").first("missing")).rejects.toThrow(
        /no such column/,
      );
    } finally {
      db.close();
      db.close(); // idempotent
    }
    const walPath = `${dbPath}-wal`;
    expect(!existsSync(walPath) || Bun.file(walPath).size === 0).toBe(true);
  });
});

describe("LocalR2Bucket streaming, concurrency, symlink & pagination safety", () => {
  test("enforces atomic exclusive create under concurrency and Headers If-None-Match", async () => {
    const dir = makeTempDir("rin-r2-race-");
    const bucket = createLocalR2Bucket(dir);

    const winners = (
      await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          bucket.put("_locks/race.lock", `worker-${i}`, { onlyIf: { etagDoesNotMatch: "*" } }),
        ),
      )
    ).filter(Boolean);
    expect(winners.length).toBe(1);

    const headerCreate1 = await bucket.put("_locks/hdr.lock", "a", {
      onlyIf: new Headers({ "If-None-Match": "*" }),
    });
    const headerCreate2 = await bucket.put("_locks/hdr.lock", "b", {
      onlyIf: new Headers({ "If-None-Match": "*" }),
    });
    expect(headerCreate1).not.toBeNull();
    expect(headerCreate2).toBeNull();
  });

  test("streams put/get lazily with accurate bodyUsed and supports byte ranges", async () => {
    const dir = makeTempDir("rin-r2-stream-");
    const bucket = createLocalR2Bucket(dir);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("01234"));
        controller.enqueue(new TextEncoder().encode("56789"));
        controller.close();
      },
    });
    const put = await bucket.put("bin/stream.txt", stream);
    expect(put?.size).toBe(10);

    const obj = (await bucket.get("bin/stream.txt")) as R2ObjectBody;
    expect(obj.bodyUsed).toBe(false);
    expect(await new Response(obj.body).text()).toBe("0123456789");
    expect(obj.bodyUsed).toBe(true);

    const ranged = (await bucket.get("bin/stream.txt", {
      range: { offset: 2, length: 4 },
    })) as R2ObjectBody;
    expect(await ranged.text()).toBe("2345");

    const suffixed = (await bucket.get("bin/stream.txt", {
      range: { suffix: 3 },
    })) as R2ObjectBody;
    expect(await suffixed.text()).toBe("789");
  });

  test("blocks symlinks, null bytes, backslashes, and paginates delimited prefixes", async () => {
    const dir = makeTempDir("rin-r2-sec-");
    const outside = join(dir, "secret.txt");
    writeFileSync(outside, "top-secret", "utf8");
    const bucket = createLocalR2Bucket(join(dir, "store"));

    symlinkSync(outside, join(dir, "store/objects/evil.txt"));
    await expect(bucket.get("evil.txt")).rejects.toThrow(/symlink|escapes/);
    await expect(bucket.put("bad\0key", "x")).rejects.toThrow(/Invalid R2 object key/);
    await expect(bucket.put("bad\\key", "x")).rejects.toThrow(/Invalid R2 object key/);

    await bucket.put("a/1.txt", "1");
    await bucket.put("a/2.txt", "2");
    await bucket.put("b/1.txt", "3");
    await bucket.put("c/1.txt", "4");

    const p1 = await bucket.list({ delimiter: "/", limit: 2 });
    expect(p1.delimitedPrefixes).toEqual(["a/", "b/"]);
    expect(p1.truncated).toBe(true);
    if (!p1.truncated) throw new Error("Expected truncated list");
    const p2 = await bucket.list({ delimiter: "/", limit: 2, cursor: p1.cursor });
    expect(p2.delimitedPrefixes).toEqual(["c/"]);
    expect(p2.truncated).toBe(false);
  });
});

describe("LocalTaskQueue backpressure, delaySeconds, and graceful shutdown", () => {
  test("enforces maxQueueSize and waits for in-flight task on shutdown()", async () => {
    let releaseTask!: () => void;
    let taskFinished = false;
    const started = new Promise<void>((r) => {
      releaseTask = r;
    });

    let blockResolve!: () => void;
    const block = new Promise<void>((r) => {
      blockResolve = r;
    });

    const queue = createLocalTaskQueue<number>(
      async (batch) => {
        if (batch.messages[0]!.body === 1) {
          releaseTask();
          await block;
          taskFinished = true;
        }
        batch.ackAll();
      },
      { maxQueueSize: 2, baseBackoffMs: 5 },
    );

    await queue.send(1);
    await started;
    await queue.send(2);
    await queue.send(3);
    await expect(queue.send(4)).rejects.toThrow(/full/);

    const shutdownPromise = queue.shutdown(2_000);
    setTimeout(() => blockResolve(), 25);
    await shutdownPromise;
    expect(taskFinished).toBe(true);
  });

  test("honors delaySeconds on send()", async () => {
    const received: number[] = [];
    const t0 = Date.now();
    const queue = createLocalTaskQueue<number>((batch) => {
      received.push(batch.messages[0]!.body);
      batch.ackAll();
    });
    await queue.send(99, { delaySeconds: 0.03 });
    await queue.drain(2_000);
    queue.stop();
    expect(received).toEqual([99]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(20);
  });
});

describe("LocalAssetsFetcher security, MIME types, and 304 headers", () => {
  test("blocks symlinks, verifies required MIME types, and strips Content-Length on 304", async () => {
    const dir = makeTempDir("rin-assets-edge-");
    const assetsDir = join(dir, "public");
    mkdirSync(join(assetsDir, "assets"), { recursive: true });
    const outside = join(dir, "outside.txt");
    writeFileSync(outside, "nope", "utf8");
    symlinkSync(outside, join(assetsDir, "leak.txt"));

    const fixtures: Array<[string, string]> = [
      ["a.js", "application/javascript"],
      ["b.mjs", "application/javascript"],
      ["c.css", "text/css"],
      ["d.woff2", "font/woff2"],
      ["e.svg", "image/svg+xml"],
      ["f.webp", "image/webp"],
      ["g.avif", "image/avif"],
      ["h.json", "application/json"],
      ["assets/page.html", "text/html"],
    ];
    for (const [rel] of fixtures) {
      writeFileSync(join(assetsDir, rel), "x", "utf8");
    }

    const assets = createLocalAssetsFetcher(assetsDir);
    expect((await assets.fetch("http://localhost/leak.txt")).status).toBe(404);
    expect((await assets.fetch("http://localhost/a%00.js")).status).toBe(404);

    for (const [rel, expectedMime] of fixtures) {
      const res = await assets.fetch(`http://localhost/${rel}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain(expectedMime);
      if (rel.endsWith(".html")) {
        expect(res.headers.get("cache-control")).toBe("no-cache, must-revalidate");
      }
    }

    const first = await assets.fetch("http://localhost/a.js");
    const notMod = await assets.fetch("http://localhost/a.js", {
      headers: { "If-None-Match": first.headers.get("etag")! },
    });
    expect(notMod.status).toBe(304);
    expect(notMod.headers.get("content-length")).toBeNull();
  });
});

describe("CronScheduler strict parsing & non-overlapping guard", () => {
  test("rejects trailing garbage and matches daily 0 1 * * * accurately", () => {
    expect(() => parseCronExpression("15foo * * * *")).toThrow();
    expect(() => parseCronExpression("1.5 * * * *")).toThrow();
    expect(() => parseCronExpression("*/0 * * * *")).toThrow();
    expect(matchesCronExpression("0 1 * * *", new Date("2026-12-20T01:00:00.000Z"))).toBe(true);
    expect(matchesCronExpression("0 1 * * *", new Date("2026-12-20T01:01:00.000Z"))).toBe(false);
  });

  test("prevents overlapping ticks and survives synchronous throws", async () => {
    let minute = 0;
    let slowCount = 0;
    let siblingCount = 0;
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((r) => {
      releaseSlow = r;
    });

    const handle = startCronScheduler(
      ["* * * * *", "*/1 * * * *", "0-59 * * * *"],
      (ev) => {
        if (ev.cron === "* * * * *") {
          throw new Error("sync boom");
        }
        if (ev.cron === "*/1 * * * *") {
          slowCount += 1;
          return slowGate;
        }
        siblingCount += 1;
      },
      { intervalMs: 10, now: () => Date.parse("2026-12-20T01:00:00.000Z") + minute++ * 60_000 },
    );

    await new Promise((r) => setTimeout(r, 45));
    releaseSlow();
    handle.stop();
    expect(slowCount).toBe(1);
    expect(siblingCount).toBeGreaterThanOrEqual(2);
  });
});

describe("startSelfHostedServer graceful shutdown", () => {
  test("drains queued SQLite writes before closing DB", async () => {
    const dir = makeTempDir("rin-graceful-");
    const workerFile = join(dir, "worker.js");
    writeFileSync(
      workerFile,
      `
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/enqueue") {
      await env.TASK_QUEUE.send({ value: "persisted" });
      return new Response("ok");
    }
    return new Response("ok");
  },
  async queue(batch, env) {
    await new Promise((r) => setTimeout(r, 30));
    await env.DB.exec("CREATE TABLE IF NOT EXISTS qlog (v TEXT)");
    await env.DB.prepare("INSERT INTO qlog (v) VALUES (?)").bind(batch.messages[0].body.value).run();
    batch.ackAll();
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
      skipMigrations: true,
      silent: true,
      installSignalHandlers: false,
    });
    await fetch(`${handle.url}/enqueue`);
    await handle.stop();

    const verifyDb = createSqliteD1Database(handle.dbPath);
    try {
      const row = await verifyDb.prepare("SELECT v FROM qlog").first<{ v: string }>();
      expect(row?.v).toBe("persisted");
    } finally {
      verifyDb.close();
    }
  });
});

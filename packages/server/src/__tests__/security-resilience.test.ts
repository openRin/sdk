import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readSetting } from "@openrin/core";
import type { RinEnv } from "../env.ts";
import { readServerPluginSnapshot } from "../host/plugin-host-snapshot.ts";
import { createApiApp } from "../index.ts";
import { runAiChatCompletion } from "../infra/ai-provider.ts";
import { getOrCreateSigningSecret } from "../infra/crypto.ts";
import {
  isBlockedRemoteHost,
  readResponseBytesLimited,
  safeFetchRemoteBytes,
} from "../infra/utils.ts";
import { handleQueue } from "../runtime.ts";
import { buildSafeBlobHeaders } from "../storage/headers.ts";
import { signAndFetchS3 } from "../storage/s3-signing.ts";

function createFailingDb(message: string): D1Database {
  const err = new Error(message);
  const stmt = {
    bind: () => stmt,
    first: async () => {
      throw err;
    },
    all: async () => {
      throw err;
    },
    run: async () => {
      throw err;
    },
    raw: async () => {
      throw err;
    },
  };
  return {
    prepare: () => stmt,
    batch: async () => {
      throw err;
    },
    exec: async () => {
      throw err;
    },
    dump: async () => new ArrayBuffer(0),
    withSession: () => createFailingDb(message),
  } as unknown as D1Database;
}

describe("SSRF & streaming fetch hardening", () => {
  test("isBlockedRemoteHost blocks private, link-local, metadata, NAT64, 6to4, zone IDs, and obfuscated IPs", () => {
    for (const host of [
      "localhost",
      "localhost.",
      "sub.localhost",
      "metadata.google.internal",
      "metadata.goog",
      "instance-data",
      "intranet",
      "127.0.0.1",
      "127.1",
      "0177.0.0.1",
      "2130706433",
      "0x7f000001",
      "169.254.169.254",
      "10.0.0.1",
      "172.16.0.1",
      "192.168.1.1",
      "100.64.0.1",
      "224.0.0.1",
      "[::1]",
      "::",
      "fe80::1%eth0",
      "fc00::1",
      "fd12::1",
      "::ffff:127.0.0.1",
      "64:ff9b::127.0.0.1",
      "2002:7f00:1::1",
      "100::1",
      "2001:db8::1",
    ]) {
      expect(isBlockedRemoteHost(host)).toBe(true);
    }

    for (const host of [
      "example.com",
      "cdn.example.org.",
      "1.1.1.1",
      "172.15.0.1",
      "[2606:4700:4700::1111]",
    ]) {
      expect(isBlockedRemoteHost(host)).toBe(false);
    }
  });

  test("safeFetchRemoteBytes rejects credentials, caps streaming payloads, and strips sensitive headers on cross-origin redirects", async () => {
    await expect(
      safeFetchRemoteBytes("https://user:pass@example.com/a.png", {
        fetchImpl: (async () => new Response("ok")) as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/credentials/i);

    const oversizedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(64));
        controller.enqueue(new Uint8Array(64));
        controller.close();
      },
    });
    await expect(
      safeFetchRemoteBytes("https://example.com/big.bin", {
        maxBytes: 100,
        fetchImpl: (async () =>
          new Response(oversizedStream, {
            status: 200,
            headers: { "Content-Type": "application/octet-stream" },
          })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/exceeds 100 bytes/i);

    const seenHeaders: Headers[] = [];
    const result = await safeFetchRemoteBytes("https://origin-a.example.com/start", {
      headers: {
        Authorization: "Bearer secret-token",
        Cookie: "sid=abc",
        "X-Keep": "yes",
      },
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        seenHeaders.push(new Headers(init?.headers));
        if (String(input).startsWith("https://origin-a.example.com")) {
          return new Response(null, {
            status: 302,
            headers: { Location: "https://origin-b.example.com/final" },
          });
        }
        return new Response("hello", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        });
      }) as unknown as typeof fetch,
    });
    expect(new TextDecoder().decode(result.bytes)).toBe("hello");
    expect(seenHeaders[0]?.get("authorization")).toBe("Bearer secret-token");
    expect(seenHeaders[1]?.get("authorization")).toBeNull();
    expect(seenHeaders[1]?.get("cookie")).toBeNull();
    expect(seenHeaders[1]?.get("x-keep")).toBe("yes");
  });

  test("readResponseBytesLimited cancels stream when exceeding limit", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(80));
        controller.enqueue(new Uint8Array(80));
      },
      cancel() {
        cancelled = true;
      },
    });
    const out = await readResponseBytesLimited(new Response(stream), 100);
    expect(out).toBeNull();
    expect(cancelled).toBe(true);
  });

  test("buildSafeBlobHeaders neutralizes JS and XSLT active content types", () => {
    for (const mime of [
      "text/javascript",
      "application/javascript",
      "text/xsl",
      "application/xslt+xml",
    ]) {
      const h = buildSafeBlobHeaders(new Headers({ "Content-Type": mime }));
      expect(h.get("content-type")).toBe("application/octet-stream");
      expect(h.get("content-disposition")).toBe("attachment");
      expect(h.get("x-content-type-options")).toBe("nosniff");
    }
  });
});

describe("HTTP security headers & CORS CSRF guard", () => {
  test("sets default security headers and blocks cross-origin mutating requests without Bearer", async () => {
    const sqlite = new Database(":memory:");
    const kernelSql = readFileSync(
      resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
      "utf8",
    );
    sqlite.exec(kernelSql);
    const db = {
      prepare: (query: string) => {
        const wrap = (params: unknown[] = []): D1PreparedStatement =>
          ({
            bind: (...next: unknown[]) => wrap(next),
            first: async () => (sqlite.prepare(query).get(...(params as [])) as unknown) ?? null,
            all: async () => ({
              success: true,
              results: sqlite.prepare(query).all(...(params as [])),
              meta: {},
            }),
            run: async () => {
              sqlite.prepare(query).run(...(params as []));
              return { success: true, results: [], meta: {} };
            },
            raw: async () => [],
          }) as unknown as D1PreparedStatement;
        return wrap();
      },
      batch: async () => [],
      exec: async (q: string) => {
        sqlite.exec(q);
        return { count: 0, duration: 0 };
      },
      dump: async () => new ArrayBuffer(0),
      withSession: () => db,
    } as unknown as D1Database;

    const app = createApiApp();
    const env = { DB: db } as unknown as RinEnv;

    const healthRes = await app.fetch(new Request("https://blog.example/v1/health"), env);
    expect(healthRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(healthRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(healthRes.headers.get("permissions-policy")).toBeNull();
    expect(healthRes.headers.get("x-frame-options")).toBeNull();
    expect(healthRes.headers.get("content-security-policy")).toBeNull();

    // Admin HTML route gets strict framing & permissions headers; public HTML does not
    app.get(
      "/public-page",
      () => new Response("<h1>Public</h1>", { headers: { "Content-Type": "text/html" } }),
    );
    app.get(
      "/admin/dashboard",
      () => new Response("<h1>Admin</h1>", { headers: { "Content-Type": "text/html" } }),
    );

    const publicHtmlRes = await app.fetch(new Request("https://blog.example/public-page"), env);
    expect(publicHtmlRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(publicHtmlRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(publicHtmlRes.headers.get("x-frame-options")).toBeNull();
    expect(publicHtmlRes.headers.get("content-security-policy")).toBeNull();
    expect(publicHtmlRes.headers.get("permissions-policy")).toBeNull();

    const adminHtmlRes = await app.fetch(new Request("https://blog.example/admin/dashboard"), env);
    expect(adminHtmlRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(adminHtmlRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(adminHtmlRes.headers.get("x-frame-options")).toBe("DENY");
    expect(adminHtmlRes.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(adminHtmlRes.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=()",
    );

    const blockedCsrf = await app.fetch(
      new Request("https://blog.example/v1/auth/login", {
        method: "POST",
        headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
        body: "{}",
      }),
      env,
    );
    expect(blockedCsrf.status).toBe(403);

    // Reverse proxy with X-Forwarded-Proto: https matches Origin: https://blog.example
    const forwardedAllowed = await app.fetch(
      new Request("http://blog.example/v1/admin/settings", {
        method: "PATCH",
        headers: {
          Origin: "https://blog.example",
          "X-Forwarded-Proto": "https",
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
      env,
    );
    expect(forwardedAllowed.status).toBe(401);

    // Reverse proxy with multi-value X-Forwarded-Proto / X-Forwarded-Host
    const forwardedHostAllowed = await app.fetch(
      new Request("http://127.0.0.1:3000/v1/admin/settings", {
        method: "PATCH",
        headers: {
          Origin: "https://blog.example",
          "X-Forwarded-Proto": "https, http",
          "X-Forwarded-Host": "blog.example, 127.0.0.1:3000",
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
      env,
    );
    expect(forwardedHostAllowed.status).toBe(401);

    // SITE_ORIGIN env matches Origin: https://blog.example
    const envWithSiteOrigin = { DB: db, SITE_ORIGIN: "https://blog.example" } as unknown as RinEnv;
    const siteOriginAllowed = await app.fetch(
      new Request("http://internal.local:8787/v1/admin/settings", {
        method: "PATCH",
        headers: {
          Origin: "https://blog.example",
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
      envWithSiteOrigin,
    );
    expect(siteOriginAllowed.status).toBe(401);

    const allowedWithBearer = await app.fetch(
      new Request("https://blog.example/v1/admin/settings", {
        method: "PATCH",
        headers: {
          Origin: "https://cli.example",
          Authorization: "Bearer invalid-token",
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
      env,
    );
    // Reaches auth middleware instead of CSRF 403
    expect(allowedWithBearer.status).toBe(401);
  });

  test("runAiChatCompletion allows self-hosted/LAN endpoints and does not set redirect: error", async () => {
    const originalFetch = globalThis.fetch;
    let seenUrl = "";
    let seenRedirect: RequestRedirect | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenRedirect = init?.redirect;
      return new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const result = await runAiChatCompletion(createFailingDb("unused"), undefined, {
        messages: [{ role: "user", content: "ping" }],
        preloadedAiConfig: {
          apiUrl: "http://127.0.0.1:11434/v1",
          apiKey: "ollama",
          model: "llama3",
          prompt: "test",
        },
      });
      expect(result).toEqual({ ok: true, text: "hi", provider: "external-api" });
      expect(seenUrl).toBe("http://127.0.0.1:11434/v1/chat/completions");
      expect(seenRedirect).toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("signAndFetchS3 uses redirect: manual and rejects 3xx redirects without following", async () => {
    const originalFetch = globalThis.fetch;
    let seenRedirect: RequestRedirect | undefined;
    let canceled = false;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenRedirect = init?.redirect;
      const body = new ReadableStream({
        cancel() {
          canceled = true;
        },
      });
      return new Response(body, {
        status: 302,
        headers: { Location: "http://169.254.169.254/latest/meta-data/" },
      });
    }) as typeof fetch;

    try {
      await expect(
        signAndFetchS3(
          {
            s3Endpoint: "https://s3.example.com",
            s3Bucket: "media",
            s3Region: "auto",
            s3AccessHost: "https://cdn.example.com",
            s3AccessKeyId: "AKIAEXAMPLE",
            s3SecretAccessKey: "SECRETEXAMPLE",
            s3ForcePathStyle: true,
          },
          "PUT",
          "uploads/test.png",
          new Uint8Array([1, 2, 3]),
          "image/png",
        ),
      ).rejects.toThrow(/unexpected redirect \(302\)/);
      expect(seenRedirect).toBe("manual");
      expect(canceled).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("error hygiene & queue exponential backoff", () => {
  test("re-throws real DB errors instead of silently swallowing them", async () => {
    const brokenDb = createFailingDb("D1_ERROR: internal timeout");
    const missingTableDb = createFailingDb("no such table: site_settings");

    await expect(getOrCreateSigningSecret(brokenDb)).rejects.toThrow(/internal timeout/);
    await expect(readSetting(brokenDb, "site.name", "fallback")).rejects.toThrow(
      /internal timeout/,
    );
    await expect(readSetting(missingTableDb, "site.name", "fallback")).resolves.toBe("fallback");
    await expect(readServerPluginSnapshot(brokenDb, [])).rejects.toThrow(/internal timeout/);
    const fallbackSnap = await readServerPluginSnapshot(missingTableDb, []);
    expect(fallbackSnap.epoch).toBe(1);
  });

  test("handleQueue retries failed tasks with exponential backoff capped at 300s", async () => {
    const retries: Array<{ delaySeconds?: number } | undefined> = [];
    const sqlite = new Database(":memory:");
    const kernelSql = readFileSync(
      resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
      "utf8",
    );
    sqlite.exec(kernelSql);
    const db = {
      prepare: (query: string) => {
        const wrap = (params: unknown[] = []): D1PreparedStatement =>
          ({
            bind: (...next: unknown[]) => wrap(next),
            first: async () => (sqlite.prepare(query).get(...(params as [])) as unknown) ?? null,
            all: async () => ({
              success: true,
              results: sqlite.prepare(query).all(...(params as [])),
              meta: {},
            }),
            run: async () => ({ success: true, results: [], meta: {} }),
            raw: async () => [],
          }) as unknown as D1PreparedStatement;
        return wrap();
      },
      batch: async () => [],
      exec: async () => ({ count: 0, duration: 0 }),
      dump: async () => new ArrayBuffer(0),
      withSession: () => db,
    } as unknown as D1Database;

    const fakeHost = {
      reconcileForQueue: async () => {},
      dispatchQueueTask: async () => {
        throw new Error("boom");
      },
    };
    const batch = {
      messages: [1, 2, 7].map((attempts) => ({
        attempts,
        body: { type: "test:fail", data: {} },
        ack: () => {},
        retry: (opts?: { delaySeconds?: number }) => {
          retries.push(opts);
        },
      })),
    } as unknown as MessageBatch<unknown>;

    await handleQueue(
      batch,
      { DB: db } as unknown as RinEnv,
      {} as ExecutionContext,
      [],
      [],
      fakeHost as never,
    );
    expect(retries).toEqual([{ delaySeconds: 10 }, { delaySeconds: 20 }, { delaySeconds: 300 }]);
  });
});

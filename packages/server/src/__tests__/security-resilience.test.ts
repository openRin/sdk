import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readSetting } from "@openrin/core";
import type { RinEnv, ServerEnv } from "../env.ts";
import { readServerPluginSnapshot } from "../host/plugin-host-snapshot.ts";
import { Router } from "../host/router.ts";
import { createApiApp } from "../index.ts";
import { runAiChatCompletion } from "../infra/ai-provider.ts";
import {
  getOrCreateSigningSecret,
  getSigningSecretReadOnly,
  sha256Hex,
  signAccessToken,
} from "../infra/crypto.ts";
import {
  isBlockedRemoteHost,
  isCloudMetadataHost,
  readResponseBytesLimited,
  safeFetchRemoteBytes,
} from "../infra/utils.ts";
import { resolveAuthMiddleware } from "../middleware/auth.ts";
import { dynamicCorsMiddleware } from "../middleware/cors.ts";
import { handleQueue } from "../runtime.ts";
import { buildSafeBlobHeaders } from "../storage/headers.ts";
import { listStorageObjects, MAX_S3_LIST_XML_BYTES } from "../storage/list.ts";
import { MAX_S3_UPLOAD_BYTES, putStorageObjectStream } from "../storage/operations.ts";
import {
  buildS3Target,
  createPresignedS3PutUrl,
  executeSignedS3,
  signAndFetchS3,
} from "../storage/s3-signing.ts";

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

    // Reverse proxy with multi-value X-Forwarded-Proto / X-Forwarded-Host:
    // rejected without SITE_ORIGIN when host is non-loopback, allowed when SITE_ORIGIN matches
    const untrustedLoopbackFwdHost = await app.fetch(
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
    expect(untrustedLoopbackFwdHost.status).toBe(403);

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
      { ...env, SITE_ORIGIN: "https://blog.example" },
    );
    expect(forwardedHostAllowed.status).toBe(401);

    // Spoofed X-Forwarded-Host on non-loopback origin must be rejected with 403
    const spoofedFwdHost = await app.fetch(
      new Request("https://blog.example/v1/admin/settings", {
        method: "PATCH",
        headers: {
          Origin: "https://evil.example",
          "X-Forwarded-Proto": "https",
          "X-Forwarded-Host": "evil.example",
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
      env,
    );
    expect(spoofedFwdHost.status).toBe(403);

    // Malformed X-Forwarded-Host values must be rejected even on loopback
    for (const badHost of ["user@evil.example", "evil.example/path", "evil.example:99999"]) {
      const malformedRes = await app.fetch(
        new Request("http://127.0.0.1:3000/v1/admin/settings", {
          method: "PATCH",
          headers: {
            Origin: "https://evil.example",
            "X-Forwarded-Proto": "https",
            "X-Forwarded-Host": badHost,
            "Content-Type": "application/json",
          },
          body: "{}",
        }),
        env,
      );
      expect(malformedRes.status).toBe(403);
    }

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

  test("isCloudMetadataHost blocks cloud metadata ranges while allowing loopback and private LAN", () => {
    for (const host of [
      "169.254.169.254",
      "169.254.170.2",
      "169.254.0.1",
      "100.100.100.200",
      "0xa9fea9fe",
      "2852039166",
      "0251.0376.0251.0376",
      "169.254.43518",
      "[fd00:ec2::254]",
      "fd00:ec2::254",
      "[fe80::1]",
      "fe80::1%eth0",
      "[::ffff:169.254.169.254]",
      "[64:ff9b::169.254.169.254]",
      "[2002:a9fe:a9fe::1]",
      "metadata.google.internal",
      "metadata.google.internal.",
      "sub.google.internal",
      "metadata.goog",
      "metadata.azure.internal",
      "metadata.ec2.internal",
      "metadata.tencentyun.com",
      "instance-data",
    ]) {
      expect(isCloudMetadataHost(host)).toBe(true);
    }

    for (const host of [
      "127.0.0.1",
      "localhost",
      "[::1]",
      "10.0.0.5",
      "172.16.0.10",
      "192.168.1.50",
      "api.openai.com",
      "ollama.internal",
      "host.docker.internal",
      "[2606:4700:4700::1111]",
    ]) {
      expect(isCloudMetadataHost(host)).toBe(false);
    }
  });

  test("runAiChatCompletion allows self-hosted/LAN endpoints, uses redirect: manual, rejects 3xx, and blocks cloud metadata", async () => {
    const originalFetch = globalThis.fetch;
    let seenUrl = "";
    let seenRedirect: RequestRedirect | undefined;
    let fetchCalls = 0;
    let redirectCanceled = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      fetchCalls += 1;
      seenUrl = String(input);
      seenRedirect = init?.redirect;
      if (seenUrl.includes("redirect.example")) {
        const body = new ReadableStream({
          cancel() {
            redirectCanceled = true;
          },
        });
        return new Response(body, {
          status: 302,
          headers: { Location: "https://evil.example/steal" },
        });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      // 1) Local Ollama 127.0.0.1 allowed with redirect: "manual"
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
      expect(seenRedirect).toBe("manual");

      // 2) Private LAN vLLM allowed
      const lanResult = await runAiChatCompletion(createFailingDb("unused"), undefined, {
        messages: [{ role: "user", content: "ping" }],
        preloadedAiConfig: {
          apiUrl: "http://192.168.1.42:8000/v1",
          apiKey: "local-key",
          model: "qwen",
          prompt: "test",
        },
      });
      expect(lanResult).toEqual({ ok: true, text: "hi", provider: "external-api" });

      // 3) 3xx redirect rejected without following and body cancelled
      const redirectResult = await runAiChatCompletion(createFailingDb("unused"), undefined, {
        messages: [{ role: "user", content: "ping" }],
        preloadedAiConfig: {
          apiUrl: "https://redirect.example/v1",
          apiKey: "sk-secret",
          model: "gpt-4o-mini",
          prompt: "test",
        },
      });
      expect(redirectResult.ok).toBe(false);
      expect(redirectCanceled).toBe(true);
      expect(fetchCalls).toBe(3);

      // 4) Cloud metadata endpoints blocked before fetch is invoked
      for (const apiUrl of [
        "http://169.254.169.254/latest/meta-data",
        "http://169.254.170.2/v2/credentials",
        "http://metadata.google.internal/computeMetadata/v1",
        "http://[fd00:ec2::254]/latest/meta-data",
        "http://metadata.azure.internal/metadata/instance",
      ]) {
        const metaRes = await runAiChatCompletion(createFailingDb("unused"), undefined, {
          messages: [{ role: "user", content: "ping" }],
          preloadedAiConfig: {
            apiUrl,
            apiKey: "sk-secret",
            model: "gpt-4o-mini",
            prompt: "test",
          },
        });
        expect(metaRes.ok).toBe(false);
      }
      expect(fetchCalls).toBe(3);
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

  test("S3 signing/target helpers reject cloud metadata hosts and credentials before fetch", async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response("should not be called", { status: 200 });
    }) as unknown as typeof fetch;

    try {
      const blockedConfigs = [
        { s3Endpoint: "http://169.254.169.254", s3Bucket: "latest", s3ForcePathStyle: true },
        {
          s3Endpoint: "https://metadata.google.internal",
          s3Bucket: "computeMetadata",
          s3ForcePathStyle: true,
        },
        { s3Endpoint: "http://[fd00:ec2::254]", s3Bucket: "meta", s3ForcePathStyle: true },
        { s3Endpoint: "http://100.100.100.200", s3Bucket: "meta", s3ForcePathStyle: true },
        {
          s3Endpoint: "http://google.internal",
          s3Bucket: "metadata",
          s3ForcePathStyle: false,
        },
        {
          s3Endpoint: "https://user:pass@s3.example.com",
          s3Bucket: "media",
          s3ForcePathStyle: true,
        },
      ];
      for (const partial of blockedConfigs) {
        const cfg = {
          s3Region: "auto",
          s3AccessHost: "",
          s3AccessKeyId: "AKIA",
          s3SecretAccessKey: "SECRET",
          ...partial,
        };
        expect(() => buildS3Target(cfg, "uploads/a.png")).toThrow(/not allowed/i);
        await expect(executeSignedS3(cfg, "GET", "uploads/a.png")).rejects.toThrow(/not allowed/i);
        await expect(createPresignedS3PutUrl(cfg, "uploads/a.png", "image/png")).rejects.toThrow(
          /not allowed/i,
        );
      }
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("listStorageObjects rejects oversized S3 ListObjectsV2 XML and cancels stream", async () => {
    const originalFetch = globalThis.fetch;
    let canceled = false;
    const chunkSize = 1024 * 1024;
    let sent = 0;
    globalThis.fetch = (async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent > MAX_S3_LIST_XML_BYTES + chunkSize) {
            controller.close();
            return;
          }
          sent += chunkSize;
          controller.enqueue(new Uint8Array(chunkSize).fill(65));
        },
        cancel() {
          canceled = true;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "application/xml" },
      });
    }) as unknown as typeof fetch;

    try {
      await expect(
        listStorageObjects({} as RinEnv, {
          s3Endpoint: "https://s3.example.com",
          s3Bucket: "media",
          s3Region: "auto",
          s3AccessHost: "",
          s3AccessKeyId: "AKIA",
          s3SecretAccessKey: "SECRET",
          s3ForcePathStyle: true,
        }),
      ).rejects.toThrow(/maximum allowed size/i);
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

  test("getSigningSecretReadOnly and auth middleware avoid INSERT on GET JWT verification and emit X-Rin-Degraded on PAT write quota", async () => {
    let writes = 0;
    const emptyDb = {
      prepare: (sql: string) => {
        const isWrite = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql);
        const wrap = (): D1PreparedStatement =>
          ({
            bind: () => wrap(),
            first: async () => null,
            all: async () => ({ success: true, results: [], meta: {} }),
            run: async () => {
              if (isWrite) writes += 1;
              return { success: true, results: [], meta: { changes: 0 } };
            },
          }) as unknown as D1PreparedStatement;
        return wrap();
      },
    } as unknown as D1Database;

    expect(await getSigningSecretReadOnly(emptyDb)).toBeNull();
    expect(writes).toBe(0);

    const jwt = await signAccessToken({ sub: 1, sid: "s1" }, "super-secret-signing-key-123456");
    const app = new Router<ServerEnv>();
    app.use("*", async (c, next) => {
      c.set("db", emptyDb);
      await next();
    });
    app.use("*", resolveAuthMiddleware);
    app.get("/check", (c) => c.json({ user: c.get("user") }));

    const jwtRes = await app.fetch(
      new Request("https://rin.example/check", {
        headers: { Authorization: `Bearer ${jwt}` },
      }),
      { DB: emptyDb } as RinEnv,
    );
    expect(jwtRes.status).toBe(200);
    expect((await jwtRes.json()) as { user: unknown }).toEqual({ user: null });
    expect(writes).toBe(0);

    const pat = "rin_pat_degraded_test_token";
    const patHash = await sha256Hex(pat);
    const patDb = {
      prepare: (sql: string) => {
        const wrap = (): D1PreparedStatement =>
          ({
            bind: () => wrap(),
            first: async () =>
              sql.includes("FROM api_tokens")
                ? {
                    token_id: 9,
                    expires_at: null,
                    id: 1,
                    username: "admin",
                    display_name: "Admin",
                    email: null,
                    avatar_url: null,
                    role: "admin",
                    status: "active",
                    created_at: "2026-01-01T00:00:00.000Z",
                    token_hash: patHash,
                  }
                : null,
            all: async () => ({ success: true, results: [], meta: {} }),
            run: async () => {
              throw new Error("D1_ERROR: daily row write limit exceeded");
            },
          }) as unknown as D1PreparedStatement;
        return wrap();
      },
    } as unknown as D1Database;

    const patApp = new Router<ServerEnv>();
    patApp.use("*", async (c, next) => {
      c.set("db", patDb);
      await next();
    });
    patApp.use("*", resolveAuthMiddleware);
    patApp.get("/check", (c) => c.json({ role: c.get("user")?.role }));

    const patRes = await patApp.fetch(
      new Request("https://rin.example/check", {
        headers: { Authorization: `Bearer ${pat}` },
      }),
      { DB: patDb } as RinEnv,
    );
    expect(patRes.status).toBe(200);
    expect(patRes.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");
  });

  test("putStorageObjectStream enforces MAX_S3_UPLOAD_BYTES in S3 fallback", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > MAX_S3_UPLOAD_BYTES + 2 * 1024 * 1024) {
          controller.close();
          return;
        }
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const s3Cfg = {
      s3Endpoint: "https://s3.example.com",
      s3Bucket: "media",
      s3Region: "auto",
      s3AccessKeyId: "AKIA",
      s3SecretAccessKey: "SECRET",
      s3AccessHost: "",
      s3ForcePathStyle: false,
    };
    await expect(
      putStorageObjectStream({} as RinEnv, s3Cfg, "big.bin", stream, "application/octet-stream"),
    ).rejects.toMatchObject({ status: 413 });
    expect(cancelled).toBe(true);
  });

  test("dynamicCorsMiddleware disallows https->http downgrade and non-loopback X-Forwarded-Host on loopback", async () => {
    const emptyCorsDb = {
      prepare: () => {
        const stmt = {
          bind: () => stmt,
          first: async () => null,
          all: async () => ({ success: true, results: [], meta: {} }),
          run: async () => ({ success: true, results: [], meta: {} }),
        };
        return stmt;
      },
    } as unknown as D1Database;
    const app = new Router<ServerEnv>();
    app.use("*", async (c, next) => {
      c.set("db", emptyCorsDb);
      await next();
    });
    app.use("*", dynamicCorsMiddleware);
    app.post("/mutate", (c) => c.json({ ok: true }));

    const downgradeRes = await app.fetch(
      new Request("https://rin.example/mutate", {
        method: "POST",
        headers: {
          Origin: "http://rin.example",
          "X-Forwarded-Proto": "http",
          "X-Forwarded-Host": "rin.example",
        },
      }),
      {
        DB: emptyCorsDb,
        SITE_ORIGIN: "https://rin.example",
      } as unknown as RinEnv,
    );
    expect(downgradeRes.status).toBe(403);

    const evilLoopbackRes = await app.fetch(
      new Request("http://127.0.0.1:8787/mutate", {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          "X-Forwarded-Proto": "https",
          "X-Forwarded-Host": "evil.example",
        },
      }),
      { DB: emptyCorsDb } as unknown as RinEnv,
    );
    expect(evilLoopbackRes.status).toBe(403);

    const validLoopbackRes = await app.fetch(
      new Request("http://127.0.0.1:8787/mutate", {
        method: "POST",
        headers: {
          Origin: "http://localhost:5173",
          "X-Forwarded-Proto": "http",
          "X-Forwarded-Host": "localhost:5173",
        },
      }),
      { DB: emptyCorsDb } as unknown as RinEnv,
    );
    expect(validLoopbackRes.status).toBe(200);
  });
});

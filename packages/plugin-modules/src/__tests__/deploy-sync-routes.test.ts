import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { Router } from "@openrin/contracts/router";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { registerSyncRoutes } from "../deploy/deploy-sync-routes.ts";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const TEST_PRIVATE_KEY_PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

describe("GET /status opportunistic saveDeployConfig quota resilience", () => {
  test("returns refreshed status payload even when saveDeployConfig throws D1 quota error", async () => {
    const storedConfig = {
      app: {
        id: 42,
        slug: "rin-test-app",
        name: "Rin Test",
        htmlUrl: "https://github.com/apps/rin-test-app",
        installUrl: "https://github.com/apps/rin-test-app/installations/new",
        createdAt: "2026-01-01T00:00:00Z",
        privateKeyPem: TEST_PRIVATE_KEY_PEM,
      },
      installation: {
        id: 99,
        accountLogin: "acme",
        repoFullName: "acme/blog",
        defaultBranch: "main",
        workflowFile: "deploy.yml",
      },
      pendingDeploy: false,
      lastDeploy: null,
    };

    const fakeDb = {
      prepare: (sql: string) => ({
        bind: function () {
          return this;
        },
        first: async () => {
          if (sql.includes("SELECT")) {
            return { value_json: JSON.stringify(storedConfig) };
          }
          return null;
        },
        all: async () => ({ success: true, results: [], meta: {} }),
        run: async () => {
          if (sql.includes("INSERT") || sql.includes("UPDATE")) {
            throw new Error("D1_ERROR: daily row write limit exceeded");
          }
          return { success: true, results: [], meta: {} };
        },
      }),
      batch: async () => {
        throw new Error("D1_ERROR: daily row write limit exceeded");
      },
    } as unknown as D1Database;

    const app = new Router<ServerEnv>();
    app.use("*", async (c, next) => {
      c.set("db", fakeDb);
      await next();
    });
    registerSyncRoutes(app);

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/access_tokens")) {
        return new Response(JSON.stringify({ token: "ghs_test" }), { status: 201 });
      }
      if (url.includes("/installation/repositories")) {
        return new Response(
          JSON.stringify({
            repositories: [{ full_name: "acme/blog", default_branch: "main", private: false }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/actions/variables/RIN_PLUGINS")) {
        return new Response(JSON.stringify({ value: "@openrin/plugin-demo" }), { status: 200 });
      }
      if (url.includes("/actions/variables/RIN_VERSION")) {
        return new Response(JSON.stringify({ value: "1.2.12" }), { status: 200 });
      }
      if (url.includes("/actions/workflows/") && url.includes("/runs")) {
        return new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 777,
                status: "completed",
                conclusion: "success",
                html_url: "https://github.com/acme/blog/actions/runs/777",
                created_at: "2026-01-02T00:00:00Z",
                head_branch: "main",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/actions/workflows")) {
        return new Response(
          JSON.stringify({
            workflows: [{ path: ".github/workflows/deploy.yml", name: "Deploy", state: "active" }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/branches")) {
        return new Response(JSON.stringify([{ name: "main" }]), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    try {
      const res = await app.fetch(new Request("https://rin.example/status?refresh=1"), {
        DB: fakeDb,
      } as RinEnv);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        plugins: string[];
        pluginsSyncError: string | null;
        lastDeploy: { status: string; conclusion: string | null } | null;
      };
      expect(body.pluginsSyncError).toBeNull();
      expect(body.plugins).toEqual(["@openrin/plugin-demo"]);
      expect(body.lastDeploy?.status).toBe("completed");
      expect(body.lastDeploy?.conclusion).toBe("success");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("GET /deploy-status quota and GitHub error resilience", () => {
  const storedConfig = {
    app: {
      id: 42,
      slug: "rin-test-app",
      name: "Rin Test",
      htmlUrl: "https://github.com/apps/rin-test-app",
      installUrl: "https://github.com/apps/rin-test-app/installations/new",
      createdAt: "2026-01-01T00:00:00Z",
      privateKeyPem: TEST_PRIVATE_KEY_PEM,
    },
    installation: {
      id: 99,
      accountLogin: "acme",
      repoFullName: "acme/blog",
      defaultBranch: "main",
      workflowFile: "deploy.yml",
    },
    pendingDeploy: false,
    lastDeploy: {
      status: "queued",
      conclusion: null,
      triggeredAt: "2026-01-01T00:00:00Z",
      workflowFile: "deploy.yml",
      ref: "main",
    },
  };

  function createApp(saveError: Error | null) {
    const fakeDb = {
      prepare: (sql: string) => ({
        bind: function () {
          return this;
        },
        first: async () => {
          if (sql.includes("SELECT")) {
            return { value_json: JSON.stringify(storedConfig) };
          }
          return null;
        },
        all: async () => ({ success: true, results: [], meta: {} }),
        run: async () => {
          if (saveError && (sql.includes("INSERT") || sql.includes("UPDATE"))) {
            throw saveError;
          }
          return { success: true, results: [], meta: {} };
        },
      }),
      batch: async () => {
        if (saveError) throw saveError;
        return [];
      },
    } as unknown as D1Database;

    const app = new Router<ServerEnv>();
    app.use("*", async (c, next) => {
      c.set("db", fakeDb);
      await next();
    });
    registerSyncRoutes(app);
    return { app, fakeDb };
  }

  test("returns latestRun when saveDeployConfig throws D1 quota error", async () => {
    const { app, fakeDb } = createApp(new Error("D1_ERROR: daily row write limit exceeded"));
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/access_tokens")) {
        return new Response(JSON.stringify({ token: "ghs_test" }), { status: 201 });
      }
      if (url.includes("/actions/workflows/") && url.includes("/runs")) {
        return new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 888,
                status: "completed",
                conclusion: "success",
                html_url: "https://github.com/acme/blog/actions/runs/888",
                created_at: "2026-01-03T00:00:00Z",
                head_branch: "main",
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    try {
      const res = await app.fetch(new Request("https://rin.example/deploy-status"), {
        DB: fakeDb,
      } as RinEnv);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        lastDeploy: { status: string; conclusion: string | null } | null;
      };
      expect(body.lastDeploy?.status).toBe("completed");
      expect(body.lastDeploy?.conclusion).toBe("success");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("catches GitHub API errors cleanly instead of returning raw 500", async () => {
    const { app, fakeDb } = createApp(null);
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: "Bad credentials" }), {
        status: 401,
      })) as unknown as typeof fetch;

    try {
      const res = await app.fetch(new Request("https://rin.example/deploy-status"), {
        DB: fakeDb,
      } as RinEnv);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        lastDeploy: { status: string } | null;
        syncError?: string;
      };
      expect(body.lastDeploy?.status).toBe("queued");
      expect(typeof body.syncError).toBe("string");
      expect(body.syncError!.length).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

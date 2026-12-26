import { Database, type SQLQueryBindings } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type BuildInfoDTO,
  type PluginDeployStatusDTO,
  RELEASE_CHANNELS,
  type ReleaseChannelsDTO,
  SELECTABLE_RELEASE_CHANNELS,
} from "@openrin/contracts";
import { SETTING_KEYS, upsertSiteSetting } from "@openrin/core";
import { createApiApp, type RinEnv } from "@openrin/server";
import type { StoredPluginDeployConfig } from "../deploy/deploy-store.ts";
import { ghRequest, normalizeRinVersionSpec } from "../deploy/github-app-api.ts";
import { pickDefaultDeployWorkflow } from "../deploy/github-app-workflows.ts";
import {
  buildReleaseChannelsDto,
  clearNpmDistTagsCache,
  fetchNpmDistTags,
  mapNpmDistTags,
} from "../deploy/npm-dist-tags.ts";
import { resolveChannelPreview, resolveModulesRouteState } from "../plugin-deploy/helpers.ts";
import { modulesServerPlugin } from "../server.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearNpmDistTagsCache();
});

function createTestD1(sqlite: Database): D1Database {
  const wrapStmt = (query: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...values: unknown[]) => wrapStmt(query, values),
      first: async <T = unknown>() =>
        (sqlite.prepare(query).get(...(bound as SQLQueryBindings[])) as T | undefined) ?? null,
      run: async () => {
        sqlite.prepare(query).run(...(bound as SQLQueryBindings[]));
        return { success: true, results: [], meta: {} };
      },
      all: async <T = unknown>() => ({
        success: true,
        results: sqlite.prepare(query).all(...(bound as SQLQueryBindings[])) as T[],
        meta: {},
      }),
      raw: async () => [],
    }) as unknown as D1PreparedStatement;

  return {
    prepare: (query: string) => wrapStmt(query),
    dump: async () => new ArrayBuffer(0),
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) =>
      Promise.all(stmts.map((s) => s.all<T>())),
    exec: async (query: string) => {
      sqlite.exec(query);
      return { count: 0, duration: 0 };
    },
    withSession: () => createTestD1(sqlite),
  } as unknown as D1Database;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input)),
  );
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function generateTestPrivateKeyPem(): Promise<string> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 1024,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const b64 = Buffer.from(pkcs8).toString("base64");
  return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
}

async function setupRouteHarness(buildInfo?: BuildInfoDTO) {
  const sqlite = new Database(":memory:");
  const kernelSql = readFileSync(
    resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
    "utf8",
  );
  sqlite.exec(kernelSql);

  const pat = "rin_pat_release_channel_test_token";
  const patHash = await sha256Hex(pat);
  sqlite
    .prepare(
      "INSERT INTO users (username, display_name, role, status) VALUES ('admin', 'Admin', 'admin', 'active')",
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO api_tokens (user_id, name, token_hash, prefix) VALUES (1, 'test', ?, 'rin_pat_')",
    )
    .run(patHash);

  const db = createTestD1(sqlite);
  const app = createApiApp({
    buildInfo,
    plugins: [
      {
        id: "modules",
        defaultEnabled: true,
        locked: true,
        manifest: {
          id: "modules",
          name: "Modules",
          description: "Modules",
          defaultEnabled: true,
          locked: true,
          slots: [],
        },
        load: () => modulesServerPlugin,
      },
    ],
  });

  return {
    db,
    app,
    env: { DB: db } as unknown as RinEnv,
    authHeader: `Bearer ${pat}`,
  };
}

describe("normalizeRinVersionSpec", () => {
  test("accepts primary channels case-insensitively and maps legacy rc/alpha to release", () => {
    expect(RELEASE_CHANNELS).toEqual(["release", "rc", "alpha", "nightly", "dev"]);
    expect(SELECTABLE_RELEASE_CHANNELS).toEqual(["release", "nightly", "dev"]);
    expect(normalizeRinVersionSpec("release")).toBe("release");
    expect(normalizeRinVersionSpec("RC")).toBe("release");
    expect(normalizeRinVersionSpec(" Alpha ")).toBe("release");
    expect(normalizeRinVersionSpec("Nightly")).toBe("nightly");
    expect(normalizeRinVersionSpec("dev")).toBe("dev");
    expect(normalizeRinVersionSpec(" DEV ")).toBe("dev");
  });

  test("rejects deprecated beta channel", () => {
    expect(normalizeRinVersionSpec("beta")).toBeNull();
    expect(normalizeRinVersionSpec("BETA")).toBeNull();
  });

  test("accepts strict semver and strips optional leading v", () => {
    expect(normalizeRinVersionSpec("1.2.3")).toBe("1.2.3");
    expect(normalizeRinVersionSpec("v1.2.3")).toBe("1.2.3");
    expect(normalizeRinVersionSpec("V2.0.1-alpha.23")).toBe("2.0.1-alpha.23");
    expect(normalizeRinVersionSpec("1.0.1-nightly.20261218.abc1234")).toBe(
      "1.0.1-nightly.20261218.abc1234",
    );
  });

  test("rejects malformed strings and shell injection payloads", () => {
    const bad = [
      "",
      "   ",
      "latest",
      "vrelease",
      "1.2",
      "1.2.3+build",
      "1.2.3; rm -rf /",
      "$(whoami)",
      "`id`",
      "1.2.3 && echo pwned",
      "1.2.3\n4.5.6",
      "../1.2.3",
      "release rc",
    ];
    for (const spec of bad) {
      expect(normalizeRinVersionSpec(spec)).toBeNull();
    }
  });
});

describe("pickDefaultDeployWorkflow", () => {
  test("prioritizes deploy.yml over deploy-next.yml and deploy-prod.yml", () => {
    expect(
      pickDefaultDeployWorkflow([
        { path: ".github/workflows/deploy-next.yml", fileName: "deploy-next.yml", name: "Next" },
        { path: ".github/workflows/deploy.yml", fileName: "deploy.yml", name: "Deploy" },
      ]),
    ).toBe("deploy.yml");

    expect(
      pickDefaultDeployWorkflow([
        { path: ".github/workflows/deploy-prod.yml", fileName: "deploy-prod.yml", name: "Prod" },
        { path: ".github/workflows/deploy-next.yml", fileName: "deploy-next.yml", name: "Next" },
      ]),
    ).toBe("deploy-next.yml");
  });
});

describe("npm-dist-tags resolution and caching", () => {
  test("maps 4 npm dist-tags with release fallback to latest and ignores beta/dev", () => {
    const mapped = mapNpmDistTags({
      latest: "1.2.0",
      rc: "1.3.0-rc.1",
      alpha: "1.3.0-alpha.4",
      nightly: "1.3.0-nightly.1",
      beta: "1.3.0-beta.1",
      dev: "1.3.0-dev.1",
      ignored: 123,
    });
    expect(mapped).toEqual({
      release: "1.2.0",
      rc: "1.3.0-rc.1",
      alpha: "1.3.0-alpha.4",
      nightly: "1.3.0-nightly.1",
    });
    expect(mapped.dev ?? null).toBeNull();

    expect(mapNpmDistTags({ release: "2.0.0", latest: "1.9.0" })).toEqual({ release: "2.0.0" });
  });

  test("caches dist-tags within 5-minute TTL and bypasses when refresh=true", async () => {
    let calls = 0;
    const mockFetch = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ latest: `1.0.${calls}` }), { status: 200 });
    }) as unknown as typeof fetch;

    const first = await fetchNpmDistTags("@openrin/cli", { fetchImpl: mockFetch, now: 1000 });
    const cached = await fetchNpmDistTags("@openrin/cli", { fetchImpl: mockFetch, now: 2000 });
    const refreshed = await fetchNpmDistTags("@openrin/cli", {
      fetchImpl: mockFetch,
      now: 2000,
      refresh: true,
    });

    expect(calls).toBe(2);
    expect(first.channels.release).toBe("1.0.1");
    expect(cached.channels.release).toBe("1.0.1");
    expect(refreshed.channels.release).toBe("1.0.2");
  });

  test("computes targetVersion and updateAvailable for channel and pinned modes", () => {
    const buildInfo: BuildInfoDTO = {
      sdkVersion: "1.0.0",
      appVersion: "1.0.0",
      releasePackage: "@openrin/preset-blog",
      releaseChannel: null,
    };
    const channels = { release: "1.0.0", rc: "1.1.0-rc.1" };

    const upToDate = buildReleaseChannelsDto({
      buildInfo,
      configuredVersion: "release",
      channels,
      checkedAt: "2026-12-18T00:00:00.000Z",
    });
    expect(upToDate.mode).toBe("channel");
    expect(upToDate.targetVersion).toBe("1.0.0");
    expect(upToDate.updateAvailable).toBe(false);

    const rcUpdate = buildReleaseChannelsDto({
      buildInfo,
      configuredVersion: "rc",
      channels,
      checkedAt: "2026-12-18T00:00:00.000Z",
    });
    expect(rcUpdate.mode).toBe("channel");
    expect(rcUpdate.configuredVersion).toBe("release");
    expect(rcUpdate.targetVersion).toBe("1.0.0");
    expect(rcUpdate.updateAvailable).toBe(false);

    const nightlyUpdate = buildReleaseChannelsDto({
      buildInfo,
      configuredVersion: "nightly",
      channels: { ...channels, nightly: "1.2.0-nightly.20261220" },
      checkedAt: "2026-12-18T00:00:00.000Z",
    });
    expect(nightlyUpdate.mode).toBe("channel");
    expect(nightlyUpdate.configuredVersion).toBe("nightly");
    expect(nightlyUpdate.targetVersion).toBe("1.2.0-nightly.20261220");
    expect(nightlyUpdate.updateAvailable).toBe(true);

    const pinned = buildReleaseChannelsDto({
      buildInfo,
      configuredVersion: "v1.2.3",
      channels,
      checkedAt: "2026-12-18T00:00:00.000Z",
    });
    expect(pinned.mode).toBe("pinned");
    expect(pinned.configuredVersion).toBe("1.2.3");
    expect(pinned.targetVersion).toBe("1.2.3");
    expect(pinned.updateAvailable).toBe(true);

    const devSource = buildReleaseChannelsDto({
      buildInfo,
      configuredVersion: "dev",
      channels: { ...channels, dev: "9.9.9-dev.1" },
      checkedAt: "2026-12-18T00:00:00.000Z",
    });
    expect(devSource.mode).toBe("channel");
    expect(devSource.configuredVersion).toBe("dev");
    expect(devSource.targetVersion).toBeNull();
    expect(devSource.updateAvailable).toBe(false);
  });

  test("resolveChannelPreview recomputes target version and badges live across channel switches", () => {
    const channels = {
      release: "1.0.0",
      alpha: "1.0.1-alpha27",
      nightly: "1.0.1-nightly.20261218",
    };

    expect(
      resolveChannelPreview({
        mode: "channel",
        selectedChannel: "release",
        pinnedVersion: "",
        currentVersion: "1.0.1-alpha27",
        channels,
      }),
    ).toEqual({
      targetVersion: "1.0.0",
      updateAvailable: true,
      upToDate: false,
      isSourceChannel: false,
      effectiveSpec: "release",
    });

    expect(
      resolveChannelPreview({
        mode: "channel",
        selectedChannel: "alpha",
        pinnedVersion: "",
        currentVersion: "1.0.1-alpha27",
        channels,
      }),
    ).toEqual({
      targetVersion: "1.0.1-alpha27",
      updateAvailable: false,
      upToDate: true,
      isSourceChannel: false,
      effectiveSpec: "alpha",
    });

    expect(
      resolveChannelPreview({
        mode: "channel",
        selectedChannel: "rc",
        pinnedVersion: "",
        currentVersion: "1.0.1-alpha27",
        channels,
      }),
    ).toEqual({
      targetVersion: null,
      updateAvailable: false,
      upToDate: false,
      isSourceChannel: false,
      effectiveSpec: "rc",
    });

    expect(
      resolveChannelPreview({
        mode: "channel",
        selectedChannel: "dev",
        pinnedVersion: "",
        currentVersion: "1.0.1-alpha27",
        channels: { ...channels, dev: "1.0.1-dev.ignored" },
      }),
    ).toEqual({
      targetVersion: null,
      updateAvailable: false,
      upToDate: false,
      isSourceChannel: true,
      effectiveSpec: "dev",
    });

    expect(
      resolveChannelPreview({
        mode: "pinned",
        selectedChannel: "alpha",
        pinnedVersion: "1.0.2",
        currentVersion: "1.0.1-alpha27",
        channels,
      }),
    ).toEqual({
      targetVersion: "1.0.2",
      updateAvailable: true,
      upToDate: false,
      isSourceChannel: false,
      effectiveSpec: "1.0.2",
    });
  });
});

describe("release-channels & version routes", () => {
  test("GET /release-channels works when GitHub App is not connected", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("registry.npmjs.org")) {
        return new Response(JSON.stringify({ latest: "1.2.0", rc: "1.3.0-rc.1" }), {
          status: 200,
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const { app, env, authHeader } = await setupRouteHarness({
      sdkVersion: "1.0.0",
      appVersion: "1.1.0",
      releasePackage: "@openrin/preset-blog",
      releaseChannel: null,
    });

    const res = await app.fetch(
      new Request("http://localhost/v1/admin/plugins/release-channels", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReleaseChannelsDTO;
    expect(body.currentVersion).toBe("1.1.0");
    expect(body.releasePackage).toBe("@openrin/preset-blog");
    expect(body.configuredVersion).toBeNull();
    expect(body.mode).toBe("channel");
    expect(body.targetVersion).toBe("1.2.0");
    expect(body.updateAvailable).toBe(true);
  });

  test("PUT /version validates spec, updates RIN_VERSION, and optionally dispatches deploy", async () => {
    const pem = await generateTestPrivateKeyPem();
    let storedRinVersion: string | null = "release";
    let dispatchCount = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.includes("registry.npmjs.org")) {
        return new Response(JSON.stringify({ latest: "1.0.0", rc: "1.1.0-rc.2" }), {
          status: 200,
        });
      }
      if (url.includes("/access_tokens") && method === "POST") {
        return new Response(JSON.stringify({ token: "ghs_test_token" }), { status: 201 });
      }
      if (url.endsWith("/actions/variables/RIN_PLUGINS") && method === "GET") {
        return new Response(JSON.stringify({ value: "builtin:db-migrator" }), { status: 200 });
      }
      if (url.endsWith("/actions/variables/RIN_VERSION") && method === "GET") {
        if (!storedRinVersion) return new Response(null, { status: 404 });
        return new Response(JSON.stringify({ value: storedRinVersion }), { status: 200 });
      }
      if (url.endsWith("/actions/variables/RIN_VERSION") && method === "PATCH") {
        const payload = JSON.parse(String(init?.body ?? "{}")) as { value: string };
        storedRinVersion = payload.value;
        return new Response(null, { status: 204 });
      }
      if (url.includes("/dispatches") && method === "POST") {
        dispatchCount += 1;
        return new Response(null, { status: 204 });
      }
      if (url.includes("/runs?per_page=1") && method === "GET") {
        return new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 99,
                status: "queued",
                conclusion: null,
                html_url: "https://github.com/acme/blog/actions/runs/99",
                created_at: "2026-12-18T00:00:00Z",
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;

    const { db, app, env, authHeader } = await setupRouteHarness({
      sdkVersion: "1.0.0",
      appVersion: "1.0.0",
      releasePackage: "@openrin/preset-blog",
      releaseChannel: "release",
    });

    const cfg: StoredPluginDeployConfig = {
      app: {
        id: 42,
        slug: "rin-test",
        name: "Rin Test",
        htmlUrl: "https://github.com/apps/rin-test",
        installUrl: "https://github.com/apps/rin-test/installations/new",
        createdAt: "2026-12-18T00:00:00Z",
        privateKeyPem: pem,
      },
      installation: {
        id: 7,
        accountLogin: "acme",
        repoFullName: "acme/blog",
        defaultBranch: "main",
        workflowFile: "deploy.yml",
        installedAt: "2026-12-18T00:00:00Z",
      },
      pendingDeploy: false,
      lastDeploy: null,
    };
    await upsertSiteSetting(db, SETTING_KEYS.PLUGIN_DEPLOY_CONFIG, cfg, false);

    // 1. Reject invalid version spec
    const invalidRes = await app.fetch(
      new Request("http://localhost/v1/admin/plugins/version", {
        method: "PUT",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ version: "1.0.0; rm -rf /" }),
      }),
      env,
    );
    expect(invalidRes.status).toBe(400);

    // 2. Save without deploy -> sets pendingDeploy: true
    const saveRes = await app.fetch(
      new Request("http://localhost/v1/admin/plugins/version", {
        method: "PUT",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ version: "RC", deploy: false }),
      }),
      env,
    );
    expect(saveRes.status).toBe(200);
    const saveBody = (await saveRes.json()) as {
      status: PluginDeployStatusDTO;
      releaseChannels: ReleaseChannelsDTO;
    };
    expect(storedRinVersion).toBe("release");
    expect(dispatchCount).toBe(0);
    expect(saveBody.status.configuredVersion).toBe("release");
    expect(saveBody.status.hasPendingChanges).toBe(true);
    expect(saveBody.releaseChannels.configuredVersion).toBe("release");
    expect(saveBody.releaseChannels.targetVersion).toBe("1.0.0");
    expect(saveBody.releaseChannels.updateAvailable).toBe(false);

    // 3. Save with deploy: true -> triggers dispatch, clears pendingDeploy, updates lastDeploy
    const deployRes = await app.fetch(
      new Request("http://localhost/v1/admin/plugins/version", {
        method: "PUT",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ version: "v1.1.0-rc.2", deploy: true }),
      }),
      env,
    );
    expect(deployRes.status).toBe(200);
    const deployBody = (await deployRes.json()) as {
      status: PluginDeployStatusDTO;
      releaseChannels: ReleaseChannelsDTO;
    };
    expect(storedRinVersion).toBe("1.1.0-rc.2");
    expect(dispatchCount).toBe(1);
    expect(deployBody.status.configuredVersion).toBe("1.1.0-rc.2");
    expect(deployBody.status.hasPendingChanges).toBe(false);
    expect(deployBody.status.lastDeploy?.id).toBe(99);
    expect(deployBody.releaseChannels.mode).toBe("pinned");
    expect(deployBody.releaseChannels.configuredVersion).toBe("1.1.0-rc.2");

    // 4. Source-only dev channel saves RIN_VERSION=dev cleanly with targetVersion: null
    const devRes = await app.fetch(
      new Request("http://localhost/v1/admin/plugins/version", {
        method: "PUT",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ version: "DEV", deploy: false }),
      }),
      env,
    );
    expect(devRes.status).toBe(200);
    const devBody = (await devRes.json()) as {
      status: PluginDeployStatusDTO;
      releaseChannels: ReleaseChannelsDTO;
    };
    expect(storedRinVersion).toBe("dev");
    expect(devBody.status.configuredVersion).toBe("dev");
    expect(devBody.releaseChannels.mode).toBe("channel");
    expect(devBody.releaseChannels.configuredVersion).toBe("dev");
    expect(devBody.releaseChannels.targetVersion).toBeNull();
    expect(devBody.releaseChannels.updateAvailable).toBe(false);
  });

  test("GitHub App manifest and install callbacks redirect to /admin/modules?tab=deploy", async () => {
    const pem = await generateTestPrivateKeyPem();

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.includes("/app-manifests/code123/conversions") && method === "POST") {
        return new Response(
          JSON.stringify({
            id: 77,
            slug: "rin-plugins",
            name: "Rin Plugins",
            html_url: "https://github.com/apps/rin-plugins",
            pem,
          }),
          { status: 201 },
        );
      }
      if (url.includes("/app/installations") && method === "GET") {
        return new Response(
          JSON.stringify([
            {
              id: 88,
              account: { login: "acme", avatar_url: "https://avatars.githubusercontent.com/u/1" },
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes("/access_tokens") && method === "POST") {
        return new Response(JSON.stringify({ token: "ghs_test_token" }), { status: 201 });
      }
      if (url.includes("/installation/repositories") && method === "GET") {
        return new Response(
          JSON.stringify({
            repositories: [{ full_name: "acme/blog", default_branch: "main", private: true }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/branches") && method === "GET") {
        return new Response(JSON.stringify([{ name: "main" }]), { status: 200 });
      }
      if (url.includes("/actions/workflows") && method === "GET") {
        return new Response(
          JSON.stringify({
            workflows: [{ path: ".github/workflows/deploy.yml", name: "Deploy", state: "active" }],
          }),
          { status: 200 },
        );
      }
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;

    const { app, env, authHeader } = await setupRouteHarness();

    const createCb = await app.fetch(
      new Request(
        "https://blog.example/v1/admin/plugins/github-app/callback?code=code123&state=s1",
        {
          headers: {
            Authorization: authHeader,
            Cookie: "rin_gh_app_state=s1",
          },
        },
      ),
      env,
    );
    expect(createCb.status).toBe(302);
    expect(createCb.headers.get("Location")).toBe(
      "https://blog.example/admin/modules?tab=deploy&gh_app=created",
    );

    // Stateless GitHub setup_url redirect (neither state nor cookie) succeeds.
    const statelessInstallCb = await app.fetch(
      new Request(
        "https://blog.example/v1/admin/plugins/github-app/install-callback?installation_id=88&setup_action=install",
        {
          headers: { Authorization: authHeader },
        },
      ),
      env,
    );
    expect(statelessInstallCb.status).toBe(302);
    expect(statelessInstallCb.headers.get("Location")).toBe(
      "https://blog.example/admin/modules?tab=deploy&gh_app=installed",
    );

    // Mismatched state vs cookie rejects.
    const mismatchedStateInstallCb = await app.fetch(
      new Request(
        "https://blog.example/v1/admin/plugins/github-app/install-callback?installation_id=88&state=wrong-state",
        {
          headers: { Authorization: authHeader, Cookie: "rin_gh_app_state=install-state-1" },
        },
      ),
      env,
    );
    expect(mismatchedStateInstallCb.status).toBe(400);

    // State without cookie rejects.
    const stateWithoutCookieInstallCb = await app.fetch(
      new Request(
        "https://blog.example/v1/admin/plugins/github-app/install-callback?installation_id=88&state=forged-state",
        {
          headers: { Authorization: authHeader },
        },
      ),
      env,
    );
    expect(stateWithoutCookieInstallCb.status).toBe(400);

    // Cookie without state rejects.
    const cookieWithoutStateInstallCb = await app.fetch(
      new Request(
        "https://blog.example/v1/admin/plugins/github-app/install-callback?installation_id=88",
        {
          headers: { Authorization: authHeader, Cookie: "rin_gh_app_state=install-state-1" },
        },
      ),
      env,
    );
    expect(cookieWithoutStateInstallCb.status).toBe(400);

    // Valid matching state + cookie passes.
    const installCb = await app.fetch(
      new Request(
        "https://blog.example/v1/admin/plugins/github-app/install-callback?installation_id=88&state=install-state-1",
        {
          headers: { Authorization: authHeader, Cookie: "rin_gh_app_state=install-state-1" },
        },
      ),
      env,
    );
    expect(installCb.status).toBe(302);
    expect(installCb.headers.get("Location")).toBe(
      "https://blog.example/admin/modules?tab=deploy&gh_app=installed",
    );
  });

  test("resolveModulesRouteState maps 3 tabs and backward-compatible deploy/callback routes", () => {
    expect(resolveModulesRouteState("/modules", {})).toEqual({
      tab: "builtin",
      shouldCanonicalize: false,
      canonicalQuery: {},
    });
    expect(resolveModulesRouteState("/modules", { tab: "community" })).toEqual({
      tab: "community",
      shouldCanonicalize: false,
      canonicalQuery: { tab: "community" },
    });
    expect(resolveModulesRouteState("/modules", { tab: "deploy" })).toEqual({
      tab: "deploy",
      shouldCanonicalize: false,
      canonicalQuery: { tab: "deploy" },
    });
    expect(resolveModulesRouteState("/modules", { tab: "deploy", gh_app: "created" })).toEqual({
      tab: "deploy",
      shouldCanonicalize: false,
      canonicalQuery: { tab: "deploy", gh_app: "created" },
    });
    expect(resolveModulesRouteState("/modules", { gh_app: "installed" })).toEqual({
      tab: "deploy",
      shouldCanonicalize: true,
      canonicalQuery: { tab: "deploy", gh_app: "installed" },
    });
    expect(resolveModulesRouteState("/modules/deploy", { gh_app: "created" })).toEqual({
      tab: "deploy",
      shouldCanonicalize: true,
      canonicalQuery: { tab: "deploy", gh_app: "created" },
    });
    expect(resolveModulesRouteState("/modules/deploy", {})).toEqual({
      tab: "deploy",
      shouldCanonicalize: true,
      canonicalQuery: { tab: "deploy" },
    });
    expect(resolveModulesRouteState("/modules", { deploy: "1" })).toEqual({
      tab: "deploy",
      shouldCanonicalize: true,
      canonicalQuery: { tab: "deploy" },
    });
    expect(resolveModulesRouteState("/modules", { manage: "1" })).toEqual({
      tab: "deploy",
      shouldCanonicalize: true,
      canonicalQuery: { tab: "deploy" },
    });
  });

  test("ghRequest and fetchNpmDistTags enforce redirect:manual, reject 3xx, and cap response bytes", async () => {
    const redirects: Array<RequestRedirect | undefined> = [];
    let cancelled = false;
    const redirectFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      redirects.push(init?.redirect);
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("redirect"));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 302, headers: { Location: "https://evil.example" } },
      );
    }) as unknown as typeof fetch;

    await expect(ghRequest("/repos/a/b", { fetchImpl: redirectFetch })).rejects.toThrow();
    expect(redirects.at(-1)).toBe("manual");
    expect(cancelled).toBe(true);

    cancelled = false;
    const npmRedirect = await fetchNpmDistTags("@openrin/cli", {
      refresh: true,
      fetchImpl: redirectFetch,
    });
    expect(redirects.at(-1)).toBe("manual");
    expect(cancelled).toBe(true);
    expect(npmRedirect.fetchError).toContain("302");

    const hugeFetch = (async () =>
      new Response(JSON.stringify({ release: "x".repeat(70 * 1024) }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;
    const npmHuge = await fetchNpmDistTags("@openrin/cli", {
      refresh: true,
      fetchImpl: hugeFetch,
    });
    expect(npmHuge.fetchError).toContain("maximum size");

    const ghHugeFetch = (async () =>
      new Response("x".repeat(2 * 1024 * 1024 + 1024), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;
    await expect(ghRequest("/repos/a/b", { fetchImpl: ghHugeFetch })).rejects.toThrow();
  });
});

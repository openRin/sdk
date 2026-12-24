import { afterEach, describe, expect, test } from "bun:test";
import type { OfficialPluginCatalogItemDTO, PluginRuntimeInfoDTO } from "@openrin/contracts";
import { AppError } from "@openrin/server/errors";
import {
  buildOfficialDocsUrl,
  buildUnifiedExtensionsList,
  countOfficialCatalogMatches,
  findMatchingDeploySpec,
  normalizeRepoKey,
} from "../admin/official-catalog-helpers.ts";
import {
  clearOfficialCatalogCache,
  fetchOfficialPluginCatalog,
  parseOfficialPluginCatalog,
} from "../deploy/official-catalog.ts";
import { createPluginDeployRoutes } from "../deploy/plugin-deploy.ts";

const SAMPLE_CATALOG_JSON = {
  schemaVersion: 1,
  generatedAt: "2026-12-23T00:00:00.000Z",
  docsBaseUrl: "https://docs.openrin.org",
  plugins: [
    {
      id: "reactions",
      kind: "plugin",
      repo: "openRin/plugin-reactions",
      ref: "main",
      spec: "openRin/plugin-reactions#main",
      name: "Post Reactions",
      description: "Emoji reactions",
      version: "1.0.0",
      author: "openRin",
      docsPath: "/ecosystem/plugin-reactions",
      repoUrl: "https://github.com/openRin/plugin-reactions",
      i18n: {
        "zh-CN": { name: "文章表情互动", description: "轻量级文章表情互动" },
      },
    },
    {
      id: "shiue",
      kind: "theme",
      repo: "openRin/theme-shiue",
      ref: "main",
      spec: "openRin/theme-shiue#main",
      name: "Shiue",
      description: "Minimalist waterfall theme",
      version: "1.0.0",
      author: "Xeu / Rin",
      docsPath: "/ecosystem/theme-shiue",
      repoUrl: "https://github.com/openRin/theme-shiue",
    },
  ],
};

function makeRuntimePlugin(
  overrides: Partial<PluginRuntimeInfoDTO> & { id: string },
): PluginRuntimeInfoDTO {
  return {
    kind: "plugin",
    name: overrides.id,
    description: "",
    version: "1.0.0",
    enabled: true,
    locked: false,
    community: false,
    state: "active",
    providedServices: [],
    requiredServices: [],
    optionalServices: [],
    ownedTables: [],
    pendingMigrations: [],
    configSchema: [],
    config: {},
    ...overrides,
  };
}

function asFetch(fn: () => Promise<Response>): typeof fetch {
  return fn as unknown as typeof fetch;
}

function makeCatalogItem(
  overrides: Partial<OfficialPluginCatalogItemDTO> & { id: string; repo: string },
): OfficialPluginCatalogItemDTO {
  return {
    kind: "plugin",
    ref: "main",
    spec: `${overrides.repo}#main`,
    name: overrides.id,
    description: "",
    version: "1.0.0",
    author: "openRin",
    docsPath: `/ecosystem/${overrides.id}`,
    repoUrl: `https://github.com/${overrides.repo}`,
    ...overrides,
  };
}

afterEach(() => {
  clearOfficialCatalogCache();
});

describe("official-catalog server fetcher", () => {
  test("parses valid catalog, caches within TTL, and bypasses cache on refresh", async () => {
    let calls = 0;
    const fetchImpl = asFetch(async () => {
      calls++;
      return new Response(JSON.stringify(SAMPLE_CATALOG_JSON), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const first = await fetchOfficialPluginCatalog({
      catalogUrl: "https://docs.openrin.org/plugins.json",
      fetchImpl,
      now: 1_000,
    });
    expect(calls).toBe(1);
    expect(first.fetchError).toBeUndefined();
    expect(first.plugins).toHaveLength(2);
    expect(first.plugins[0]?.id).toBe("reactions");

    const cached = await fetchOfficialPluginCatalog({
      catalogUrl: "https://docs.openrin.org/plugins.json",
      fetchImpl,
      now: 2_000,
    });
    expect(calls).toBe(1);
    expect(cached.plugins).toHaveLength(2);

    const refreshed = await fetchOfficialPluginCatalog({
      catalogUrl: "https://docs.openrin.org/plugins.json",
      fetchImpl,
      refresh: true,
      now: 3_000,
    });
    expect(calls).toBe(2);
    expect(refreshed.checkedAt).toBe(new Date(3_000).toISOString());
  });

  test("returns fetchError on HTTP failure while preserving cached entries", async () => {
    let mode: "ok" | "fail" = "ok";
    const fetchImpl = asFetch(async () => {
      if (mode === "ok") {
        return new Response(JSON.stringify(SAMPLE_CATALOG_JSON), { status: 200 });
      }
      return new Response("boom", { status: 502 });
    });

    await fetchOfficialPluginCatalog({
      catalogUrl: "https://example.test/plugins.json",
      fetchImpl,
      now: 10_000,
    });

    mode = "fail";
    const res = await fetchOfficialPluginCatalog({
      catalogUrl: "https://example.test/plugins.json",
      fetchImpl,
      refresh: true,
      now: 20_000,
    });
    expect(res.fetchError).toContain("HTTP 502");
    expect(res.plugins).toHaveLength(2);
  });

  test("rejects oversized responses and invalid schema payloads", async () => {
    const oversized = new Response("x".repeat(130 * 1024), {
      status: 200,
      headers: { "Content-Length": String(130 * 1024) },
    });
    const overRes = await fetchOfficialPluginCatalog({
      catalogUrl: "https://example.test/big.json",
      fetchImpl: asFetch(async () => oversized),
    });
    expect(overRes.fetchError).toContain("exceeds maximum size");
    expect(overRes.plugins).toHaveLength(0);

    expect(() => parseOfficialPluginCatalog({ schemaVersion: 2, plugins: [] })).toThrow(
      /schemaVersion/,
    );
    expect(() =>
      parseOfficialPluginCatalog({
        schemaVersion: 1,
        plugins: [
          {
            ...SAMPLE_CATALOG_JSON.plugins[0],
            docsPath: "//evil.example/path",
          },
        ],
      }),
    ).toThrow(/docsPath/);
  });

  test("strips unsafe i18n keys", () => {
    const raw = JSON.parse(`{
      "schemaVersion": 1,
      "docsBaseUrl": "https://docs.openrin.org",
      "plugins": [{
        "id": "reactions",
        "kind": "plugin",
        "repo": "openRin/plugin-reactions",
        "ref": "main",
        "spec": "openRin/plugin-reactions#main",
        "name": "Post Reactions",
        "description": "Emoji",
        "docsPath": "/ecosystem/plugin-reactions",
        "repoUrl": "https://github.com/openRin/plugin-reactions",
        "i18n": {
          "zh-CN": { "name": "互动" },
          "__proto__": { "name": "evil" },
          "constructor": { "name": "evil" }
        }
      }]
    }`) as unknown;

    const parsed = parseOfficialPluginCatalog(raw);
    expect(parsed.plugins[0]?.i18n?.["zh-CN"]?.name).toBe("互动");
    expect(Object.hasOwn(parsed.plugins[0]?.i18n ?? {}, "__proto__")).toBe(false);
    expect(Object.hasOwn(parsed.plugins[0]?.i18n ?? {}, "constructor")).toBe(false);
  });

  test("rejects mismatched spec repo, invalid repoUrl path, unsafe docsBaseUrl, and redirects", async () => {
    expect(() =>
      parseOfficialPluginCatalog({
        schemaVersion: 1,
        plugins: [
          {
            ...SAMPLE_CATALOG_JSON.plugins[0],
            spec: "evil/plugin-reactions#main",
          },
        ],
      }),
    ).toThrow(/does not match repo/);

    expect(() =>
      parseOfficialPluginCatalog({
        schemaVersion: 1,
        plugins: [
          {
            ...SAMPLE_CATALOG_JSON.plugins[0],
            repoUrl: "https://github.com/openRin/plugin-reactions-evil",
          },
        ],
      }),
    ).toThrow(/repoUrl/);

    expect(() =>
      parseOfficialPluginCatalog({
        schemaVersion: 1,
        plugins: [
          {
            ...SAMPLE_CATALOG_JSON.plugins[0],
            repoUrl: "https://github.com/other/repo",
          },
        ],
      }),
    ).toThrow(/repoUrl/);

    const sanitized = parseOfficialPluginCatalog({
      ...SAMPLE_CATALOG_JSON,
      docsBaseUrl: "http://docs.openrin.org/sub/?q=1#frag",
    });
    expect(sanitized.docsBaseUrl).toBe("https://docs.openrin.org");

    const withPath = parseOfficialPluginCatalog({
      ...SAMPLE_CATALOG_JSON,
      docsBaseUrl: "https://docs.example.org/docs/?a=1#b",
    });
    expect(withPath.docsBaseUrl).toBe("https://docs.openrin.org");

    const cleanWithPath = parseOfficialPluginCatalog({
      ...SAMPLE_CATALOG_JSON,
      docsBaseUrl: "https://docs.example.org/docs/",
    });
    expect(cleanWithPath.docsBaseUrl).toBe("https://docs.example.org/docs");

    let seenRedirect: RequestRedirect | undefined;
    let canceled = false;
    const redirectRes = await fetchOfficialPluginCatalog({
      catalogUrl: "https://docs.openrin.org/redirect.json",
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        seenRedirect = init?.redirect;
        return {
          ok: false,
          status: 302,
          body: {
            cancel: async () => {
              canceled = true;
            },
          },
        } as unknown as Response;
      }) as typeof fetch,
    });
    expect(seenRedirect).toBe("manual");
    expect(canceled).toBe(true);
    expect(redirectRes.fetchError).toContain("unexpected redirect (HTTP 302)");
  });

  test("GET /catalog route requires site:manage permission", async () => {
    const routes = createPluginDeployRoutes();
    routes.onError((err, c) => {
      if (err instanceof AppError) {
        return c.json({ error: err.code }, err.status as 401 | 403 | 500);
      }
      return c.json({ error: "INTERNAL_ERROR" }, 500);
    });
    const res = await routes.request("/catalog", { method: "GET" });
    expect([401, 403]).toContain(res.status);
  });
});

describe("official-catalog client helpers", () => {
  test("normalizes repo keys and matches deploy specs case-insensitively", () => {
    expect(normalizeRepoKey("openRin/plugin-reactions#main")).toBe("openrin/plugin-reactions");
    expect(normalizeRepoKey("https://github.com/openRin/plugin-reactions#dev")).toBe(
      "openrin/plugin-reactions",
    );
    expect(normalizeRepoKey("builtin:db-migrator")).toBe("");
    expect(
      findMatchingDeploySpec(
        ["openrin/plugin-reactions", "openRin/theme-shiue#main"],
        "openRin/plugin-reactions#main",
      ),
    ).toBe("openrin/plugin-reactions");
  });

  test("builds localized docs URLs", () => {
    expect(
      buildOfficialDocsUrl("https://docs.openrin.org/", "/ecosystem/plugin-now", "zh-CN"),
    ).toBe("https://docs.openrin.org/ecosystem/plugin-now");
    expect(buildOfficialDocsUrl("https://docs.openrin.org", "/ecosystem/plugin-now", "en")).toBe(
      "https://docs.openrin.org/en/ecosystem/plugin-now",
    );
    expect(buildOfficialDocsUrl("https://docs.openrin.org", "/ecosystem/plugin-now", "ja")).toBe(
      "https://docs.openrin.org/en/ecosystem/plugin-now",
    );
  });

  test("orders installed -> pending -> available, deduplicates bundled plugins, filters, and searches", () => {
    const builtinOfficial = makeRuntimePlugin({ id: "turnstile", community: false });
    const installedExt = makeRuntimePlugin({
      id: "reactions",
      community: true,
      name: "Post Reactions",
    });
    const catalogItems = [
      makeCatalogItem({
        id: "turnstile",
        repo: "openRin/plugin-turnstile",
        name: "Turnstile",
      }),
      makeCatalogItem({
        id: "reactions",
        repo: "openRin/plugin-reactions",
        name: "Post Reactions",
        i18n: { "zh-CN": { name: "文章表情互动", description: "表情胶囊" } },
      }),
      makeCatalogItem({
        id: "now",
        repo: "openRin/plugin-now",
        name: "Now Page",
      }),
      makeCatalogItem({
        id: "shiue",
        kind: "theme",
        repo: "openRin/theme-shiue",
        name: "Shiue",
      }),
    ];

    const all = buildUnifiedExtensionsList({
      allPlugins: [builtinOfficial, installedExt],
      communityPlugins: [installedExt],
      catalogItems,
      deploySpecs: ["openRin/plugin-reactions#main", "openrin/theme-shiue"],
      filter: "all",
      searchQuery: "",
      locale: "zh-CN",
      matchesRuntimePlugin: (p, q) => p.name.toLowerCase().includes(q.toLowerCase()),
    });

    expect(
      all.map((e) => (e.kind === "installed" ? `in:${e.plugin.id}` : `cat:${e.item.id}`)),
    ).toEqual(["in:reactions", "cat:shiue", "cat:now"]);
    expect(all[0]?.kind === "installed" && all[0].deploySpec).toBe("openRin/plugin-reactions#main");
    expect(all[1]?.kind === "catalog" && all[1].pendingSpec).toBe("openrin/theme-shiue");

    const installedOnly = buildUnifiedExtensionsList({
      allPlugins: [builtinOfficial, installedExt],
      communityPlugins: [installedExt],
      catalogItems,
      deploySpecs: ["openrin/theme-shiue"],
      filter: "installed",
      searchQuery: "",
      locale: "zh-CN",
      matchesRuntimePlugin: () => true,
    });
    expect(installedOnly).toHaveLength(1);

    const availableOnly = buildUnifiedExtensionsList({
      allPlugins: [builtinOfficial, installedExt],
      communityPlugins: [installedExt],
      catalogItems,
      deploySpecs: ["openrin/theme-shiue"],
      filter: "available",
      searchQuery: "",
      locale: "zh-CN",
      matchesRuntimePlugin: () => true,
    });
    expect(availableOnly.map((e) => (e.kind === "catalog" ? e.item.id : ""))).toEqual([
      "shiue",
      "now",
    ]);

    const searchZh = buildUnifiedExtensionsList({
      allPlugins: [builtinOfficial, installedExt],
      communityPlugins: [installedExt],
      catalogItems,
      deploySpecs: [],
      filter: "all",
      searchQuery: "表情",
      locale: "zh-CN",
      matchesRuntimePlugin: () => false,
    });
    expect(searchZh).toHaveLength(1);
    expect(searchZh[0]?.kind === "installed" && searchZh[0].plugin.id).toBe("reactions");

    expect(
      countOfficialCatalogMatches({
        allPlugins: [builtinOfficial, installedExt],
        catalogItems,
        searchQuery: "now",
        locale: "en",
      }),
    ).toBe(1);
  });
});

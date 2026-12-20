import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AdminBootstrapResponse } from "@openrin/contracts";
import {
  adminBootstrapState,
  clearCache,
  clearSession,
  coreApi,
  ensureCurrentUser,
  ensureSetupStatus,
  loadAdminBootstrap,
  migrationState,
  moduleStates,
  resetAdminBootstrap,
  resetSystemNoticesForTest,
  sessionState,
} from "../index.ts";

const ADMIN_USER = {
  id: 1,
  username: "admin",
  displayName: "Admin",
  email: "admin@example.com",
  avatarUrl: null,
  role: "admin" as const,
  status: "active" as const,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const originalFetch = globalThis.fetch;

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("loadAdminBootstrap", () => {
  beforeEach(() => {
    clearCache();
    clearSession();
    sessionState.initialized = null;
    resetAdminBootstrap();
    resetSystemNoticesForTest();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("hydrates session, site, modules, resources, moduleLabels, and migrations in one request with in-flight dedup", async () => {
    const requestedPaths: string[] = [];
    const payload: AdminBootstrapResponse = {
      initialized: true,
      user: ADMIN_USER,
      permissions: ["site:manage", "modules:manage"],
      site: {
        siteName: "Rin Studio",
        siteFavicon: "",
        modules: { comments: true, friends: false },
        cacheEpoch: 4,
        activeThemeId: "classic",
      },
      resourceManifests: [
        {
          pluginId: "friends",
          id: "links",
          label: "Links",
          navOrder: 50,
          permission: "site:manage",
          primaryKey: "id",
          columns: [],
          filters: [],
          actions: [],
        },
      ],
      moduleLabels: { comments: "Comments", friends: "Friends" },
      pendingMigrations: { names: ["0009_test.sql"], count: 1 },
    };

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const path = typeof input === "string" ? input : input.toString();
      requestedPaths.push(path);
      await new Promise((r) => setTimeout(r, 15));
      return jsonResponse(payload);
    }) as typeof fetch;

    // 3 concurrent calls coalesce into 1 fetch
    const [r1, r2, r3] = await Promise.all([
      loadAdminBootstrap(),
      loadAdminBootstrap(),
      loadAdminBootstrap(),
    ]);

    expect(requestedPaths).toEqual(["/api/v1/admin/bootstrap"]);
    expect(r1.site.siteName).toBe("Rin Studio");
    expect(r2.site.siteName).toBe("Rin Studio");
    expect(r3.site.siteName).toBe("Rin Studio");

    expect(sessionState.initialized).toBe(true);
    expect(sessionState.user?.username).toBe("admin");
    expect(sessionState.permissions).toEqual(["site:manage", "modules:manage"]);
    expect(sessionState.userChecked).toBe(true);
    expect(adminBootstrapState.site?.siteName).toBe("Rin Studio");
    expect(adminBootstrapState.moduleLabels).toEqual({ comments: "Comments", friends: "Friends" });
    expect(moduleStates.value.comments).toBe(true);
    expect(moduleStates.value.friends).toBe(false);
    expect(migrationState.checked).toBe(true);
    expect(migrationState.pending).toEqual(["0009_test.sql"]);

    // Subsequent helpers reuse hydrated state without hitting network
    expect(await ensureSetupStatus()).toBe(true);
    expect((await ensureCurrentUser())?.username).toBe("admin");
    const cachedResources = await coreApi.getAdminResourcesManifest();
    expect(cachedResources.resources).toHaveLength(1);
    expect(requestedPaths).toEqual(["/api/v1/admin/bootstrap"]);
  });

  test("marks userChecked=true on unauthenticated bootstrap so ensureCurrentUser does not fetch /auth/me", async () => {
    const requestedPaths: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const path = typeof input === "string" ? input : input.toString();
      requestedPaths.push(path);
      return jsonResponse({
        initialized: true,
        user: null,
        permissions: [],
        site: {
          siteName: "Rin",
          siteFavicon: "",
          modules: {},
          cacheEpoch: 1,
          activeThemeId: null,
        },
      } satisfies AdminBootstrapResponse);
    }) as typeof fetch;

    await loadAdminBootstrap();
    expect(sessionState.initialized).toBe(true);
    expect(sessionState.user).toBeNull();
    expect(sessionState.userChecked).toBe(true);
    expect(await ensureCurrentUser()).toBeNull();
    expect(requestedPaths).toEqual(["/api/v1/admin/bootstrap"]);
  });

  test("falls back to legacy endpoints when /api/v1/admin/bootstrap returns 404", async () => {
    const requestedPaths: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const path = typeof input === "string" ? input : input.toString();
      requestedPaths.push(path);
      if (path === "/api/v1/admin/bootstrap") {
        return jsonResponse({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
      }
      if (path === "/api/v1/setup/status") {
        return jsonResponse({ initialized: true, embeddedAdminEnabled: true });
      }
      if (path === "/api/v1/auth/me") {
        return jsonResponse({
          user: ADMIN_USER,
          authMode: "cookie",
          permissions: ["site:manage"],
        });
      }
      if (path === "/api/v1/site") {
        return jsonResponse({
          site: {
            initialized: true,
            siteName: "Legacy Rin",
            siteDescription: "",
            siteAvatar: "",
            siteFavicon: "",
            activeThemeId: "classic",
            themeSettings: {},
            i18n: { defaultLocale: "en", enabledLocales: ["en"] },
            modules: { comments: true },
            cacheEpoch: 2,
            pageSize: 10,
          },
          themes: [],
        });
      }
      if (path === "/api/v1/admin/resources/manifest") {
        return jsonResponse({ resources: [] });
      }
      if (path === "/api/v1/admin/migrations") {
        return jsonResponse({ applied: [], pending: ["0002_legacy.sql"], total: 1 });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const res = await loadAdminBootstrap();
    expect(requestedPaths).toContain("/api/v1/admin/bootstrap");
    expect(requestedPaths).toContain("/api/v1/setup/status");
    expect(requestedPaths).toContain("/api/v1/auth/me");
    expect(requestedPaths).toContain("/api/v1/site");
    expect(res.site.siteName).toBe("Legacy Rin");
    expect(sessionState.user?.username).toBe("admin");
    expect(migrationState.pending).toEqual(["0002_legacy.sql"]);
    expect(adminBootstrapState.loaded).toBe(true);
  });

  test("source guards enforce shell plugin meta loading, deferred auth/roles, and un-gated dashboard widgets", () => {
    const shellSrc = readFileSync(
      resolve(import.meta.dir, "../../../admin-app/src/components/use-admin-shell.ts"),
      "utf8",
    );
    expect(shellSrc).toContain("ensureAdminPluginMetaLoaded");
    expect(shellSrc).toContain("peekSiteBootstrap()?.site?.i18n?.defaultLocale");
    expect(shellSrc).not.toContain("peekSiteBootstrap()?.site.i18n");

    const popoverSrc = readFileSync(
      resolve(import.meta.dir, "../../../admin-ui/src/components/PluginProvenancePopover.vue"),
      "utf8",
    );
    expect(popoverSrc).toContain("ensureAdminPluginMetaLoaded");
    expect(popoverSrc).toContain("@mouseenter");

    const footerSrc = readFileSync(
      resolve(import.meta.dir, "../../../plugin-auth/src/admin/SidebarUserFooter.vue"),
      "utf8",
    );
    expect(footerSrc).toContain("BUILTIN_ROLE_IDS");
    expect(footerSrc).toContain("BUILTIN_ROLE_IDS.has(role)");

    const dashboardSrc = readFileSync(
      resolve(import.meta.dir, "../../../plugin-admin-console/src/admin/DashboardPage.vue"),
      "utf8",
    );
    expect(dashboardSrc).not.toContain("getAdminSettings");
    const slotIdx = dashboardSrc.indexOf('name="dashboard:widgets"');
    const skeletonIdx = dashboardSrc.indexOf("<AdminSkeleton");
    expect(slotIdx).toBeGreaterThan(-1);
    expect(skeletonIdx).toBeGreaterThan(-1);
    expect(slotIdx).toBeLessThan(skeletonIdx);
  });
});

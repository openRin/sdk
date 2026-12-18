import { describe, expect, mock, test } from "bun:test";
import { markInitialized, setModuleStates, setSessionUser } from "@openrin/admin-runtime";
import { watch } from "vue";
import { createMemoryHistory } from "vue-router";

const MockShell = { name: "MockAdminShell", template: "<div />" };
const MockPage = { name: "MockPage", template: "<div />" };

mock.module("../components/AdminShell.vue", () => ({ default: MockShell }));
mock.module("../pages/ResourcePage.vue", () => ({ default: MockPage }));

const {
  buildChunkRecoveryUrl,
  createAdminRouter,
  DEFAULT_ADMIN_BASE,
  normalizeAdminBase,
  routeNavigationState,
} = await import("../router/index.ts");

describe("admin router helpers", () => {
  test("DEFAULT_ADMIN_BASE is /admin/", () => {
    expect(DEFAULT_ADMIN_BASE).toBe("/admin/");
  });

  test("normalizeAdminBase handles empty, root, relative, and trailing slashes", () => {
    expect(normalizeAdminBase()).toBe("/admin/");
    expect(normalizeAdminBase("")).toBe("/admin/");
    expect(normalizeAdminBase("   ")).toBe("/admin/");
    expect(normalizeAdminBase("/")).toBe("/");
    expect(normalizeAdminBase("///")).toBe("/");
    expect(normalizeAdminBase("admin")).toBe("/admin/");
    expect(normalizeAdminBase("/admin")).toBe("/admin/");
    expect(normalizeAdminBase("/admin/")).toBe("/admin/");
    expect(normalizeAdminBase("ops/panel///")).toBe("/ops/panel/");
  });

  test("buildChunkRecoveryUrl combines normalized base and route fullPath", () => {
    expect(buildChunkRecoveryUrl("/admin/", "/settings?tab=oauth")).toBe(
      "/admin/settings?tab=oauth",
    );
    expect(buildChunkRecoveryUrl("/admin", "/")).toBe("/admin/");
    expect(buildChunkRecoveryUrl("admin", "entries?page=2")).toBe("/admin/entries?page=2");
    expect(buildChunkRecoveryUrl("/", "/login")).toBe("/login");
    expect(buildChunkRecoveryUrl("/", "/")).toBe("/");
  });
});

describe("createAdminRouter", () => {
  test("defaults router base to /admin/ so resolved hrefs start with /admin/", () => {
    const router = createAdminRouter({ history: createMemoryHistory(DEFAULT_ADMIN_BASE) });
    expect(router.resolve("/").href).toBe("/admin/");
    expect(router.resolve("/resources/friends/links").href).toBe("/admin/resources/friends/links");

    // Also verify default createAdminRouter() without explicit history uses /admin/ base.
    const g = globalThis as Record<string, unknown>;
    const prevWindow = g.window;
    const prevLocation = g.location;
    const prevHistory = g.history;
    const listeners = new Map<string, Set<EventListener>>();
    const mockLocation = {
      protocol: "https:",
      pathname: "/admin/settings",
      search: "",
      hash: "",
      href: "https://example.com/admin/settings",
      assign: () => {},
    };
    const mockHistory = {
      state: null,
      replaceState: () => {},
      pushState: () => {},
      go: () => {},
    };
    g.location = mockLocation;
    g.history = mockHistory;
    g.window = {
      location: mockLocation,
      history: mockHistory,
      addEventListener: (type: string, fn: EventListener) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn);
      },
    };
    try {
      const defaultRouter = createAdminRouter();
      expect(defaultRouter.options.history.base).toBe("/admin");
      expect(defaultRouter.resolve("/").href).toBe("/admin/");
      expect(defaultRouter.resolve("/resources/friends/links").href).toBe(
        "/admin/resources/friends/links",
      );
      expect(listeners.get("vite:preloadError")?.size).toBe(1);

      // Calling createAdminRouter again replaces prior vite:preloadError listener cleanly.
      const customRouter = createAdminRouter({ base: "/panel" });
      expect(customRouter.options.history.base).toBe("/panel");
      expect(customRouter.resolve("/entries").href).toBe("/panel/entries");
      expect(listeners.get("vite:preloadError")?.size).toBe(1);
    } finally {
      if (prevWindow === undefined) delete g.window;
      else g.window = prevWindow;
      if (prevLocation === undefined) delete g.location;
      else g.location = prevLocation;
      if (prevHistory === undefined) delete g.history;
      else g.history = prevHistory;
    }
  });

  test("same-path query-only router.replace does NOT set routeNavigationState.pending to true", async () => {
    markInitialized();
    setSessionUser({
      id: 1,
      username: "admin",
      email: "admin@example.com",
      displayName: "Admin",
      avatarUrl: null,
      role: "admin",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await setModuleStates({ modules: true, "oauth-github": true });

    const router = createAdminRouter({ history: createMemoryHistory("/admin/") });
    router.addRoute("admin-shell", {
      path: "settings",
      name: "settings",
      component: MockPage,
      meta: { requiresAuth: true, skeleton: "form" },
    });
    router.addRoute("admin-shell", {
      path: "modules",
      name: "modules",
      component: MockPage,
      meta: { requiresAuth: true, skeleton: "list" },
    });

    await router.push("/settings?gh_app=created");
    await router.isReady();
    expect(router.currentRoute.value.path).toBe("/settings");
    expect(router.currentRoute.value.query.gh_app).toBe("created");
    expect(routeNavigationState.pending).toBe(false);

    const pendingTransitions: boolean[] = [];
    const stop = watch(
      () => routeNavigationState.pending,
      (val) => {
        pendingTransitions.push(val);
      },
      { flush: "sync" },
    );

    // Same-path query cleanup (like removing ?gh_app=created while dialog is open)
    await router.replace({ path: "/settings", query: {} });
    expect(router.currentRoute.value.path).toBe("/settings");
    expect(router.currentRoute.value.query.gh_app).toBeUndefined();
    expect(pendingTransitions).toEqual([]);
    expect(routeNavigationState.pending).toBe(false);

    // Cross-path navigation still sets pending=true then false
    await router.push("/modules");
    expect(router.currentRoute.value.path).toBe("/modules");
    expect(pendingTransitions).toEqual([true, false]);
    expect(routeNavigationState.pending).toBe(false);

    stop();
  });
});

import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { applyPendingMigrations } from "@openrin/db/migrations";
import { buildApp } from "../commands/build.ts";
import { formatClientHeaders } from "../commands/build-web.ts";
import { createLocalAssetsFetcher } from "../self-host/local-assets.ts";
import { createSqliteD1Database, type SqliteD1Database } from "../self-host/sqlite-d1.ts";

const SDK_ROOT = resolve(import.meta.dir, "../../../..");
const WORKSPACE_ROOTS: string[] = [];

afterAll(() => {
  while (WORKSPACE_ROOTS.length > 0) {
    rmSync(WORKSPACE_ROOTS.pop()!, { recursive: true, force: true });
  }
});

interface WorkerModule {
  fetch: (
    request: Request,
    env: Record<string, unknown>,
    ctx?: ExecutionContext,
  ) => Promise<Response>;
}

interface DirStats {
  rawBytes: number;
  gzipBytes: number;
  fileCount: number;
}

function measureDir(dir: string, extRe: RegExp): DirStats {
  if (!existsSync(dir)) return { rawBytes: 0, gzipBytes: 0, fileCount: 0 };
  let rawBytes = 0;
  let gzipBytes = 0;
  let fileCount = 0;
  const walk = (cur: string) => {
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      const full = join(cur, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (extRe.test(entry.name)) {
        const buf = readFileSync(full);
        rawBytes += buf.byteLength;
        gzipBytes += gzipSync(buf).byteLength;
        fileCount += 1;
      }
    }
  };
  walk(dir);
  return { rawBytes, gzipBytes, fileCount };
}

function linkSdkIntoWorkspace(ws: string): void {
  const nm = resolve(ws, "node_modules");
  const openrinNm = resolve(nm, "@openrin");
  mkdirSync(openrinNm, { recursive: true });

  for (const pkg of readdirSync(resolve(SDK_ROOT, "packages"), { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const target = resolve(SDK_ROOT, "packages", pkg.name);
    if (!existsSync(resolve(target, "package.json"))) continue;
    const pkgJson = JSON.parse(readFileSync(resolve(target, "package.json"), "utf8")) as {
      name?: string;
    };
    if (pkgJson.name?.startsWith("@openrin/")) {
      const sub = pkgJson.name.slice("@openrin/".length);
      const linkPath = resolve(openrinNm, sub);
      if (!existsSync(linkPath)) {
        symlinkSync(target, linkPath, "dir");
      }
    }
  }

  for (const entry of readdirSync(resolve(SDK_ROOT, "node_modules"), { withFileTypes: true })) {
    if (entry.name === "@openrin" || entry.name === ".bin") continue;
    const dest = resolve(nm, entry.name);
    if (!existsSync(dest)) {
      symlinkSync(resolve(SDK_ROOT, "node_modules", entry.name), dest, "dir");
    }
  }
}

async function createTempWorkspace(
  name: string,
  configSource: string,
  files: Record<string, string> = {},
): Promise<string> {
  const ws = mkdtempSync(join(tmpdir(), `rin-min-${name}-`));
  WORKSPACE_ROOTS.push(ws);
  linkSdkIntoWorkspace(ws);
  await Promise.all([
    Bun.write(
      resolve(ws, "package.json"),
      JSON.stringify({ name: `test-${name}`, private: true, version: "0.0.1" }, null, 2),
    ),
    Bun.write(
      resolve(ws, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { jsx: "react-jsx", jsxImportSource: "@openrin/jsx" },
      }),
    ),
    Bun.write(resolve(ws, "wrangler.jsonc"), '{ "name": "rin-minimal-test" }\n'),
    Bun.write(resolve(ws, "rin.config.ts"), configSource),
    ...Object.entries(files).map(([rel, content]) => {
      const full = resolve(ws, rel);
      mkdirSync(resolve(full, ".."), { recursive: true });
      return Bun.write(full, content);
    }),
  ]);
  return ws;
}

async function loadCompiledWorker(ws: string): Promise<WorkerModule> {
  const workerPath = resolve(ws, ".rin/dist/web/server/index.js");
  expect(existsSync(workerPath)).toBe(true);
  const mod = (await import(`${workerPath}?t=${Date.now()}-${Math.random()}`)) as {
    default?: WorkerModule;
  };
  expect(typeof mod.default?.fetch).toBe("function");
  return mod.default!;
}

async function withWorkerDb(
  fn: (db: SqliteD1Database, env: Record<string, unknown>) => Promise<void>,
  clientDir?: string,
): Promise<void> {
  const db = createSqliteD1Database(":memory:");
  try {
    await applyPendingMigrations(db, []);
    const env: Record<string, unknown> = {
      DB: db,
      RIN_DISABLE_EDGE_CACHE: "true",
      ...(clientDir ? { ASSETS: createLocalAssetsFetcher(clientDir) } : {}),
    };
    await fn(db, env);
  } finally {
    db.close();
  }
}

const MINIMAL_THEME_FILES: Record<string, string> = {
  "fixtures/theme/rin.plugin.json": JSON.stringify({
    manifestVersion: 2,
    id: "mini-theme",
    kind: "theme",
    name: "Mini Theme",
    description: "Minimal test theme",
    version: "1.0.0",
    author: "Test",
    entry: "./src/index.tsx",
    styles: "./src/style.css",
  }),
  "fixtures/theme/src/style.css": ".mini-theme-root { color: var(--rin-text); }\n",
  "fixtures/theme/src/index.tsx": `/** @jsxImportSource @openrin/jsx */
import { defineTheme } from "@openrin/theme-sdk";
export default defineTheme({
  id: "mini-theme",
  name: "Mini Theme",
  version: "1.0.0",
  description: "Minimal test theme",
  settingsSchema: [],
  Layout: ({ render, title, children }) => (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <title>{title ?? "Mini"}</title>
        {render.headAssets}
      </head>
      <body class="mini-theme-root">
        <main>{children}</main>
      </body>
    </html>
  ),
  pages: {
    NotFound: ({ model, render, slots }) => (
      <html lang="en">
        <head><title>404</title>{render.headAssets}</head>
        <body><h1>Missing: {model.path}</h1>{slots.headerActions}</body>
      </html>
    ),
  },
});
`,
};

const SSR_HELLO_PLUGIN_FILES: Record<string, string> = {
  "fixtures/ssr-hello/rin.plugin.json": JSON.stringify({
    manifestVersion: 2,
    id: "ssr-hello",
    kind: "plugin",
    name: "SSR Hello",
    description: "Minimal SSR pages",
    version: "1.0.0",
    author: "Test",
    defaultEnabled: true,
    ssr: "./src/ssr.tsx",
  }),
  "fixtures/ssr-hello/src/ssr.tsx": `/** @jsxImportSource @openrin/jsx */
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
export default defineSsrPlugin({
  id: "ssr-hello",
  inject: { required: ["ssr"] },
  apply(ctx) {
    const ssr = ctx.require("ssr");
    ssr.addPage({
      id: "ssr-hello:home",
      mode: "custom",
      match: (path) => (path === "/" || path === "/hello" ? { path } : null),
      load: async ({ path }) => ({ data: { greeting: path === "/hello" ? "Hello World" : "Home Ready" } }),
      render: ({ data, theme, site, render }) => {
        const Layout = (theme as { Layout: (p: Record<string, unknown>) => unknown }).Layout;
        return Layout({
          site,
          render,
          title: "Mini Site",
          children: <p data-greeting="">{(data as { greeting: string }).greeting}</p>,
        }) as never;
      },
    });
  },
});
`,
};

const API_PING_PLUGIN_FILES: Record<string, string> = {
  "fixtures/api-ping/rin.plugin.json": JSON.stringify({
    manifestVersion: 2,
    id: "ping",
    kind: "plugin",
    name: "Ping API",
    description: "Minimal API plugin",
    version: "1.0.0",
    author: "Test",
    defaultEnabled: true,
    server: "./src/server.ts",
    serverCapabilities: { routes: ["/v1/plugins/ping"], events: [], services: [] },
  }),
  "fixtures/api-ping/src/server.ts": `import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { Router } from "@openrin/server";
export default defineServerPlugin({
  id: "ping",
  name: "Ping API",
  description: "Minimal API plugin",
  defaultEnabled: true,
  inject: { required: ["router"] },
  apply(ctx) {
    const router = ctx.require("router");
    const sub = new Router();
    sub.get("/hello", (c) => c.json({ pong: true, source: "ping" }));
    ctx.onDispose(router.route("/v1/plugins/ping", sub));
  },
});
`,
};

const FULL_CUSTOM_PLUGIN_FILES: Record<string, string> = {
  "fixtures/notes/rin.plugin.json": JSON.stringify({
    manifestVersion: 2,
    id: "notes",
    kind: "plugin",
    name: "Notes",
    description: "Full custom plugin with API, SSR, Admin, and migration",
    version: "1.0.0",
    author: "Test",
    defaultEnabled: true,
    locked: true,
    server: "./src/server.ts",
    ssr: "./src/ssr.tsx",
    admin: "./src/admin.ts",
    migrations: "./src/migrations.ts",
    serverCapabilities: { routes: ["/v1/plugins/notes"], events: [], services: [] },
  }),
  "fixtures/notes/src/migrations.ts": `export default [
  {
    name: "0001_notes.sql",
    ownedTables: ["plugin_notes"],
    sql: "CREATE TABLE IF NOT EXISTS plugin_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL); INSERT INTO plugin_notes (body) VALUES ('first-note');",
  },
];
`,
  "fixtures/notes/src/server.ts": `import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { Router } from "@openrin/server";
export default defineServerPlugin({
  id: "notes",
  name: "Notes",
  description: "Notes API",
  defaultEnabled: true,
  ownedTables: ["plugin_notes"],
  inject: { required: ["router"] },
  apply(ctx) {
    const router = ctx.require("router");
    const sub = new Router();
    sub.get("/", async (c) => {
      const db = c.get("rawDb") as D1Database;
      const rows = await db.prepare("SELECT id, body FROM plugin_notes ORDER BY id ASC").all();
      return c.json({ items: rows.results ?? [] });
    });
    ctx.onDispose(router.route("/v1/plugins/notes", sub));
  },
});
`,
  "fixtures/notes/src/ssr.tsx": `/** @jsxImportSource @openrin/jsx */
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
export default defineSsrPlugin({
  id: "notes",
  inject: { required: ["ssr"] },
  apply(ctx) {
    const ssr = ctx.require("ssr");
    ssr.addPage({
      id: "notes:list",
      mode: "custom",
      match: (path) => (path === "/notes" ? {} : null),
      load: async ({ db }) => {
        const res = await (db as unknown as D1Database)
          .prepare("SELECT body FROM plugin_notes ORDER BY id ASC")
          .all<{ body: string }>();
        return { data: { items: (res.results ?? []).map((r) => r.body) } };
      },
      render: ({ data, theme, site, render }) => {
        const Layout = (theme as { Layout: (p: Record<string, unknown>) => unknown }).Layout;
        const items = (data as { items: string[] }).items;
        return Layout({
          site,
          render,
          title: "Notes",
          children: <ul>{items.map((text) => <li>{text}</li>)}</ul>,
        }) as never;
      },
    });
  },
});
`,
  "fixtures/notes/src/admin.ts": `import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
export default defineAdminPlugin({
  id: "notes",
  apply(ctx) {
    ctx.registerNav?.({ id: "notes", label: "Notes", to: "/notes" });
  },
});
`,
};

function logStats(label: string, ws: string): void {
  const worker = measureDir(resolve(ws, ".rin/dist/web/server"), /\.js$/);
  const client = measureDir(resolve(ws, ".rin/dist/web/client/assets"), /\.(?:js|css)$/);
  const admin = measureDir(resolve(ws, ".rin/dist/web/client/admin"), /\.(?:js|css|html)$/);
  console.log(
    `[minimal-stats] ${label}: worker=${worker.rawBytes}B/${worker.gzipBytes}Bgz (${worker.fileCount}f) client=${client.rawBytes}B/${client.gzipBytes}Bgz (${client.fileCount}f) admin=${admin.rawBytes}B/${admin.gzipBytes}Bgz (${admin.fileCount}f)`,
  );
}

describe("minimal SDK composition integration", () => {
  test("1. No-Admin Public Site builds without Admin SPA and serves SSR + theme CSS cleanly", async () => {
    const ws = await createTempWorkspace(
      "public-no-admin",
      `export default {
  plugins: ["@openrin/plugin-renderer-jsx", "local:./fixtures/theme", "local:./fixtures/ssr-hello"],
  lockedPlugins: ["renderer-jsx", "ssr-hello"],
};\n`,
      { ...MINIMAL_THEME_FILES, ...SSR_HELLO_PLUGIN_FILES },
    );

    await buildApp(ws);
    logStats("1-public-no-admin", ws);

    expect(existsSync(resolve(ws, ".rin/generated/admin-index.html"))).toBe(false);
    expect(existsSync(resolve(ws, ".rin/generated/admin-entry.ts"))).toBe(false);
    expect(existsSync(resolve(ws, ".rin/dist/admin"))).toBe(false);
    expect(existsSync(resolve(ws, ".rin/dist/web/client/admin"))).toBe(false);
    expect(readFileSync(resolve(ws, ".rin/dist/web/client/_headers"), "utf8")).toBe(
      formatClientHeaders(false),
    );
    expect(readFileSync(resolve(ws, ".rin/dist/web/client/_headers"), "utf8")).not.toContain(
      "/admin/",
    );
    expect(readFileSync(resolve(ws, ".rin/generated/worker-entry.ts"), "utf8")).toContain(
      "hasAdmin: false,",
    );

    const worker = await loadCompiledWorker(ws);
    await withWorkerDb(
      async (_db, env) => {
        const home = await worker.fetch(new Request("https://min.example/"), env);
        expect(home.status).toBe(200);
        const homeHtml = await home.text();
        expect(homeHtml).toContain("Home Ready");
        expect(homeHtml).toContain("mini-theme-root");
        expect(homeHtml).toContain('<link rel="stylesheet" href="/assets/');

        const hello = await worker.fetch(new Request("https://min.example/hello"), env);
        expect(hello.status).toBe(200);
        expect(await hello.text()).toContain("Hello World");

        const health = await worker.fetch(new Request("https://min.example/api/v1/health"), env);
        expect(health.status).toBe(200);
        const healthJson = (await health.json()) as { ok: boolean; embeddedAdminEnabled: boolean };
        expect(healthJson.ok).toBe(true);
        expect(healthJson.embeddedAdminEnabled).toBe(false);

        const admin = await worker.fetch(new Request("https://min.example/admin/"), env);
        expect(admin.status).toBe(404);

        const missing = await worker.fetch(new Request("https://min.example/nope"), env);
        expect(missing.status).toBe(404);
        expect(await missing.text()).toContain("Missing: /nope");
      },
      resolve(ws, ".rin/dist/web/client"),
    );
  }, 30_000);

  test("2. Headless API-Only Site builds without Admin SPA or themes and returns 404 on /", async () => {
    const ws = await createTempWorkspace(
      "headless-api",
      `export default {
  plugins: ["local:./fixtures/api-ping"],
  lockedPlugins: ["ping"],
};\n`,
      { ...API_PING_PLUGIN_FILES },
    );

    await buildApp(ws);
    logStats("2-headless-api", ws);

    expect(existsSync(resolve(ws, ".rin/dist/admin"))).toBe(false);
    expect(existsSync(resolve(ws, ".rin/dist/web/client/admin"))).toBe(false);
    expect(readFileSync(resolve(ws, ".rin/dist/web/client/_headers"), "utf8")).not.toContain(
      "/admin/",
    );

    const worker = await loadCompiledWorker(ws);
    await withWorkerDb(
      async (_db, env) => {
        const health = await worker.fetch(new Request("https://api.example/api/v1/health"), env);
        expect(health.status).toBe(200);
        const healthJson = (await health.json()) as { ok: boolean; embeddedAdminEnabled: boolean };
        expect(healthJson.ok).toBe(true);
        expect(healthJson.embeddedAdminEnabled).toBe(false);

        const ping = await worker.fetch(
          new Request("https://api.example/api/v1/plugins/ping/hello"),
          env,
        );
        expect(ping.status).toBe(200);
        expect(await ping.json()).toEqual({ pong: true, source: "ping" });

        const site = await worker.fetch(new Request("https://api.example/api/v1/site"), env);
        expect(site.status).toBe(200);
        const siteJson = (await site.json()) as { themes: unknown[] };
        expect(siteJson.themes).toEqual([]);

        const root = await worker.fetch(new Request("https://api.example/"), env);
        expect(root.status).toBe(404);

        const admin = await worker.fetch(new Request("https://api.example/admin/"), env);
        expect(admin.status).toBe(404);
      },
      resolve(ws, ".rin/dist/web/client"),
    );
  }, 30_000);

  test("3. Minimal Admin + Auth Shell compiles both Admin SPA and Worker cleanly", async () => {
    const ws = await createTempWorkspace(
      "admin-auth-shell",
      `export default {
  plugins: ["@openrin/plugin-auth", "@openrin/plugin-admin-console", "@openrin/plugin-modules"],
  lockedPlugins: ["auth", "admin-console", "modules"],
};\n`,
    );

    await buildApp(ws);
    logStats("3-admin-auth-shell", ws);

    expect(existsSync(resolve(ws, ".rin/dist/web/client/admin/index.html"))).toBe(true);
    expect(readFileSync(resolve(ws, ".rin/dist/web/client/_headers"), "utf8")).toContain(
      "/admin/index.html",
    );

    const worker = await loadCompiledWorker(ws);
    await withWorkerDb(
      async (_db, env) => {
        const health = await worker.fetch(new Request("https://adm.example/api/v1/health"), env);
        expect(health.status).toBe(200);
        const healthJson = (await health.json()) as { ok: boolean; embeddedAdminEnabled: boolean };
        expect(healthJson.ok).toBe(true);
        expect(healthJson.embeddedAdminEnabled).toBe(true);

        const setupStatus = await worker.fetch(
          new Request("https://adm.example/api/v1/setup/status"),
          env,
        );
        expect(setupStatus.status).toBe(200);

        const authMethods = await worker.fetch(
          new Request("https://adm.example/api/v1/auth/methods"),
          env,
        );
        expect(authMethods.status).toBe(200);

        const admin = await worker.fetch(new Request("https://adm.example/admin/"), env);
        expect(admin.status).toBe(200);
        expect(admin.headers.get("content-type")).toContain("text/html");
        expect(await admin.text()).toContain("admin/assets/");

        const root = await worker.fetch(new Request("https://adm.example/"), env);
        expect(root.status).toBe(404);
      },
      resolve(ws, ".rin/dist/web/client"),
    );
  }, 30_000);

  test("4. Full SDK Shell + Custom Plugin runs D1 migration, API, SSR, and Admin", async () => {
    const ws = await createTempWorkspace(
      "full-shell",
      `export default {
  plugins: [
    "@openrin/plugin-renderer-jsx",
    "@openrin/plugin-themes",
    "@openrin/plugin-auth",
    "@openrin/plugin-admin-console",
    "@openrin/plugin-modules",
    "local:./fixtures/theme",
    "local:./fixtures/notes",
  ],
  lockedPlugins: ["renderer-jsx", "auth", "admin-console", "modules", "notes"],
};\n`,
      { ...MINIMAL_THEME_FILES, ...FULL_CUSTOM_PLUGIN_FILES },
    );

    await buildApp(ws);
    logStats("4-full-shell", ws);

    expect(existsSync(resolve(ws, ".rin/dist/web/client/admin/index.html"))).toBe(true);

    const worker = await loadCompiledWorker(ws);
    await withWorkerDb(
      async (db, env) => {
        // Trigger initial setup to apply bundled plugin D1 migrations.
        const setup = await worker.fetch(
          new Request("https://full.example/api/v1/setup", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              siteName: "Full Test",
              username: "admin",
              displayName: "Admin",
              password: "StrongPassword!123",
              defaultLocale: "en",
            }),
          }),
          env,
        );
        expect(setup.status).toBe(201);

        const migRow = await db
          .prepare("SELECT name FROM d1_migrations WHERE name LIKE '%0001_notes.sql'")
          .first<{ name: string }>();
        expect(migRow?.name).toBe("plugin:notes:0001_notes.sql");

        const apiRes = await worker.fetch(
          new Request("https://full.example/api/v1/plugins/notes"),
          env,
        );
        expect(apiRes.status).toBe(200);
        expect(await apiRes.json()).toEqual({ items: [{ id: 1, body: "first-note" }] });

        const ssrRes = await worker.fetch(new Request("https://full.example/notes"), env);
        expect(ssrRes.status).toBe(200);
        const ssrHtml = await ssrRes.text();
        expect(ssrHtml).toContain("first-note");
        expect(ssrHtml).toContain("mini-theme-root");

        const siteRes = await worker.fetch(new Request("https://full.example/api/v1/site"), env);
        expect(siteRes.status).toBe(200);
        const siteJson = (await siteRes.json()) as {
          site: { siteName: string };
          themes: Array<{ id: string }>;
        };
        expect(siteJson.site.siteName).toBe("Full Test");
        expect(siteJson.themes.some((t) => t.id === "mini-theme")).toBe(true);
      },
      resolve(ws, ".rin/dist/web/client"),
    );

    // Re-run verification completed above.
  }, 30_000);

  test("5. Explicit admin: false skips Admin SPA even with admin plugins and cleans stale artifacts", async () => {
    const ws = await createTempWorkspace(
      "explicit-no-admin",
      `export default {
  admin: false,
  plugins: [
    "@openrin/plugin-renderer-jsx",
    "@openrin/plugin-auth",
    "@openrin/plugin-admin-console",
    "@openrin/plugin-modules",
    "local:./fixtures/theme",
    "local:./fixtures/notes",
  ],
  lockedPlugins: ["renderer-jsx", "notes"],
};\n`,
      { ...MINIMAL_THEME_FILES, ...FULL_CUSTOM_PLUGIN_FILES },
    );

    // Seed stale admin artifacts simulating a prior admin-enabled build.
    mkdirSync(resolve(ws, ".rin/generated"), { recursive: true });
    mkdirSync(resolve(ws, ".rin/dist/admin/assets"), { recursive: true });
    await Promise.all([
      Bun.write(resolve(ws, ".rin/generated/admin-index.html"), "<html>stale</html>"),
      Bun.write(resolve(ws, ".rin/generated/admin-entry.ts"), "// stale"),
      Bun.write(resolve(ws, ".rin/dist/admin/index.html"), "<html>stale</html>"),
      Bun.write(resolve(ws, ".rin/dist/admin/assets/stale.js"), "console.log('stale');"),
    ]);

    await buildApp(ws);
    expect(existsSync(resolve(ws, ".rin/generated/admin-index.html"))).toBe(false);
    expect(existsSync(resolve(ws, ".rin/generated/admin-entry.ts"))).toBe(false);
    expect(existsSync(resolve(ws, ".rin/dist/admin"))).toBe(false);
    expect(existsSync(resolve(ws, ".rin/dist/web/client/admin"))).toBe(false);
    expect(readFileSync(resolve(ws, ".rin/dist/web/client/_headers"), "utf8")).toBe(
      formatClientHeaders(false),
    );
    expect(readFileSync(resolve(ws, ".rin/generated/admin-plugins.ts"), "utf8")).toContain(
      "BUNDLED_ADMIN_PLUGINS: readonly BundledAdminPluginEntry[] = [];",
    );
    expect(readFileSync(resolve(ws, ".rin/generated/worker-entry.ts"), "utf8")).toContain(
      "hasAdmin: false,",
    );

    // Even if a stale ASSETS directory somehow contained /admin/, Worker returns 404.
    const worker = await loadCompiledWorker(ws);
    await withWorkerDb(async (_db, env) => {
      const res = await worker.fetch(new Request("https://no-admin.example/admin/"), {
        ...env,
        ASSETS: {
          async fetch() {
            return new Response("should-not-serve", { status: 200 });
          },
        },
      });
      expect(res.status).toBe(404);
    });
  }, 30_000);
});

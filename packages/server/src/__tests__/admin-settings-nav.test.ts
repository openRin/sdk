import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  AdminSettingsResponse,
  BuiltinNavItemDTO,
  SiteNavItemConfig,
} from "@openrin/contracts";
import { NAV_FOLD_DIVIDER_ID } from "@openrin/contracts";
import type { RinEnv } from "../env.ts";
import { createApiApp } from "../index.ts";
import { sha256Hex } from "../infra/crypto.ts";
import { resolveSettingsCacheScope } from "../routes/admin-settings.ts";
import { normalizeNavigationConfig } from "../routes/admin-settings-nav.ts";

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

async function setupTestEnv(): Promise<{ env: RinEnv; authHeader: string }> {
  const sqlite = new Database(":memory:");
  const kernelSql = readFileSync(
    resolve(import.meta.dir, "../../../db/migrations/0000_kernel.sql"),
    "utf8",
  );
  sqlite.exec(kernelSql);

  const pat = "rin_pat_test_nav_settings_token";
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

  return {
    env: { DB: createTestD1(sqlite) } as unknown as RinEnv,
    authHeader: `Bearer ${pat}`,
  };
}

const SAMPLE_BUILTINS: BuiltinNavItemDTO[] = [
  { target: "/", path: "/", labels: { "zh-CN": "首页", en: "Home" }, defaultLabel: "首页" },
  {
    target: "/friends",
    path: "/friends",
    labels: { "zh-CN": "友链", en: "Friends" },
    defaultLabel: "友链",
  },
];

describe("admin settings navigation API", () => {
  test("resolveSettingsCacheScope returns full for navigation updates and null reset", () => {
    expect(resolveSettingsCacheScope({ navigation: [] })).toBe("full");
    expect(resolveSettingsCacheScope({ navigation: null })).toBe("full");
  });

  test("reads builtinNavItems, saves normalized navigation, rejects unsafe/empty items, and resets to null", async () => {
    const { env, authHeader } = await setupTestEnv();
    const api = createApiApp({
      getBuiltinNavItems: () => SAMPLE_BUILTINS,
    });

    const getInitial = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(getInitial.status).toBe(200);
    const initialBody = (await getInitial.json()) as AdminSettingsResponse;
    expect(initialBody.navigation).toBeNull();
    expect(initialBody.builtinNavItems).toEqual(SAMPLE_BUILTINS);
    const initialEtag = getInitial.headers.get("etag");
    expect(initialEtag).toBeTruthy();

    // Reject javascript: XSS href
    const xssRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          navigation: [
            {
              id: "bad-1",
              kind: "custom",
              href: "javascript:alert(1)",
              label: "XSS",
              visible: true,
            },
          ],
        }),
      }),
      env,
    );
    expect(xssRes.status).toBe(400);

    // Reject protocol-relative // href
    const protoRelRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          navigation: [
            {
              id: "bad-2",
              kind: "custom",
              href: "//evil.test",
              label: "ProtoRel",
              visible: true,
            },
          ],
        }),
      }),
      env,
    );
    expect(protoRelRes.status).toBe(400);

    // Reject custom item missing label and labels
    const emptyLabelRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          navigation: [
            {
              id: "bad-3",
              kind: "custom",
              href: "/about",
              label: "   ",
              visible: true,
            },
          ],
        }),
      }),
      env,
    );
    expect(emptyLabelRes.status).toBe(400);

    // Save valid navigation config
    const saveRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          navigation: [
            {
              id: "home",
              kind: "builtin",
              target: "/",
              labels: { en: "Start", "zh-CN": "" },
              visible: true,
            },
            {
              id: "about",
              kind: "custom",
              href: "/about/",
              labels: { "zh-CN": "关于", en: "About" },
              visible: true,
              external: false,
            },
            {
              id: "github",
              kind: "custom",
              href: "https://github.com/openRin",
              label: "GitHub",
              visible: true,
              external: true,
            },
          ],
        }),
      }),
      env,
    );
    expect(saveRes.status).toBe(200);
    expect(saveRes.headers.get("X-Rin-Cache-Scope")).toBe("full");

    const getSaved = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(getSaved.status).toBe(200);
    const savedBody = (await getSaved.json()) as AdminSettingsResponse;
    expect(savedBody.navigation).toEqual([
      {
        id: "home",
        kind: "builtin",
        target: "/",
        labels: { en: "Start" },
        visible: true,
      },
      {
        id: "about",
        kind: "custom",
        href: "/about",
        labels: { "zh-CN": "关于", en: "About" },
        visible: true,
        external: false,
      },
      {
        id: "github",
        kind: "custom",
        href: "https://github.com/openRin",
        label: "GitHub",
        visible: true,
        external: true,
      },
    ]);

    // Reset navigation back to null
    const resetRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({ navigation: null }),
      }),
      env,
    );
    expect(resetRes.status).toBe(200);
    expect(resetRes.headers.get("X-Rin-Cache-Scope")).toBe("full");

    const getReset = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    const resetBody = (await getReset.json()) as AdminSettingsResponse;
    expect(resetBody.navigation).toBeNull();
  });

  test("sanitizes inline SVG icons, validates icon URLs, and preserves icon/iconOnly/tooltip on builtin and custom items", async () => {
    const { env, authHeader } = await setupTestEnv();
    const api = createApiApp({
      getBuiltinNavItems: () => SAMPLE_BUILTINS,
    });

    const patchNav = (navigation: unknown) =>
      api.fetch(
        new Request("https://example.test/v1/admin/settings", {
          method: "PATCH",
          headers: { Authorization: authHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ navigation }),
        }),
        env,
      );

    // Reject javascript: icon URL
    expect(
      (
        await patchNav([
          {
            id: "bad-js-icon",
            kind: "custom",
            href: "/about",
            label: "About",
            visible: true,
            icon: "javascript:alert(1)",
          },
        ])
      ).status,
    ).toBe(400);

    // Reject data: icon URL
    expect(
      (
        await patchNav([
          {
            id: "bad-data-icon",
            kind: "custom",
            href: "/about",
            label: "About",
            visible: true,
            icon: "data:image/svg+xml,<svg onload=alert(1)>",
          },
        ])
      ).status,
    ).toBe(400);

    // Reject protocol-relative // icon URL
    expect(
      (
        await patchNav([
          {
            id: "bad-proto-icon",
            kind: "custom",
            href: "/about",
            label: "About",
            visible: true,
            icon: "//evil.test/icon.png",
          },
        ])
      ).status,
    ).toBe(400);

    // Reject trailing non-SVG HTML after </svg>
    expect(
      (
        await patchNav([
          {
            id: "bad-trailing-html",
            kind: "custom",
            href: "/about",
            label: "About",
            visible: true,
            icon: '<svg viewBox="0 0 24 24"><path d="M0 0"/></svg><img src="https://evil.test/p.png">',
          },
        ])
      ).status,
    ).toBe(400);

    // Save valid SVG (with dangerous script/onclick/foreignObject stripped) + https URL + /blob/ URL
    const saveRes = await patchNav([
      {
        id: "builtin:/",
        kind: "builtin",
        target: "/",
        visible: true,
        icon: '<svg viewBox="0 0 24 24" onclick="alert(1)"><script>alert(2)</script><foreignObject><div>x</div></foreignObject><path d="M3 10L12 3l9 7" onload="alert(3)"/></svg>',
        iconOnly: true,
        tooltip: "  Go Home  ",
      },
      {
        id: "custom:gh",
        kind: "custom",
        href: "https://github.com/openRin",
        label: "GitHub",
        visible: true,
        external: true,
        icon: "https://example.com/github.png",
        iconOnly: true,
        tooltip: "GitHub Repo",
      },
      {
        id: "custom:blob",
        kind: "custom",
        href: "/about",
        label: "About",
        visible: true,
        icon: "/blob/icons/about.svg",
        iconOnly: false,
      },
      {
        id: "custom:no-icon",
        kind: "custom",
        href: "/notes",
        label: "Notes",
        visible: true,
        iconOnly: true,
      },
    ]);
    expect(saveRes.status).toBe(200);

    const getRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(getRes.status).toBe(200);
    const body = (await getRes.json()) as AdminSettingsResponse;
    expect(body.navigation).toHaveLength(4);

    const homeItem = body.navigation![0]!;
    expect(homeItem.kind).toBe("builtin");
    expect(homeItem.iconOnly).toBe(true);
    expect(homeItem.tooltip).toBe("Go Home");
    expect(homeItem.icon).toBeTruthy();
    expect(homeItem.icon!.startsWith("<svg")).toBe(true);
    expect(homeItem.icon).toContain('<path d="M3 10L12 3l9 7"');
    expect(homeItem.icon).not.toContain("<script");
    expect(homeItem.icon).not.toContain("onclick");
    expect(homeItem.icon).not.toContain("onload");
    expect(homeItem.icon).not.toContain("foreignObject");

    expect(body.navigation![1]).toEqual({
      id: "custom:gh",
      kind: "custom",
      href: "https://github.com/openRin",
      label: "GitHub",
      visible: true,
      external: true,
      icon: "https://example.com/github.png",
      iconOnly: true,
      tooltip: "GitHub Repo",
    });

    expect(body.navigation![2]).toEqual({
      id: "custom:blob",
      kind: "custom",
      href: "/about",
      label: "About",
      visible: true,
      icon: "/blob/icons/about.svg",
    });

    // iconOnly without an icon is cleared automatically
    expect(body.navigation![3]).toEqual({
      id: "custom:no-icon",
      kind: "custom",
      href: "/notes",
      label: "Notes",
      visible: true,
    });
  });

  test("sanitizes optional activeIcon with the same rules as icon and omits it when icon is empty", async () => {
    const { env, authHeader } = await setupTestEnv();
    const api = createApiApp({
      getBuiltinNavItems: () => SAMPLE_BUILTINS,
    });
    const patchNav = (navigation: unknown) =>
      api.fetch(
        new Request("https://example.test/v1/admin/settings", {
          method: "PATCH",
          headers: { Authorization: authHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ navigation }),
        }),
        env,
      );

    expect(
      (
        await patchNav([
          {
            id: "bad-active-scheme",
            kind: "custom",
            href: "/about",
            label: "About",
            visible: true,
            icon: "/blob/about.svg",
            activeIcon: "javascript:alert(1)",
          },
        ])
      ).status,
    ).toBe(400);

    expect(
      (
        await patchNav([
          {
            id: "bad-active-trailing-html",
            kind: "custom",
            href: "/about",
            label: "About",
            visible: true,
            icon: '<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>',
            activeIcon:
              '<svg viewBox="0 0 24 24"><path d="M0 0"/></svg><img src="https://evil.test/x.png">',
          },
        ])
      ).status,
    ).toBe(400);

    const saveRes = await patchNav([
      {
        id: "builtin:/",
        kind: "builtin",
        target: "/",
        visible: true,
        icon: '<svg viewBox="0 0 24 24"><path d="M3 10L12 3l9 7"/></svg>',
        activeIcon:
          '<svg viewBox="0 0 24 24" onclick="alert(1)"><script>alert(2)</script><path fill="currentColor" d="M3 10L12 3l9 7"/></svg>',
      },
      {
        id: "custom:orphan-active",
        kind: "custom",
        href: "/notes",
        label: "Notes",
        visible: true,
        activeIcon: "/blob/notes-active.svg",
      },
    ]);
    expect(saveRes.status).toBe(200);

    const getRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(getRes.status).toBe(200);
    const body = (await getRes.json()) as AdminSettingsResponse;
    expect(body.navigation).toHaveLength(2);

    const homeItem = body.navigation![0]!;
    expect(homeItem.activeIcon).toBeTruthy();
    expect(homeItem.activeIcon!.startsWith("<svg")).toBe(true);
    expect(homeItem.activeIcon).toContain('d="M3 10L12 3l9 7"');
    expect(homeItem.activeIcon).not.toContain("<script");
    expect(homeItem.activeIcon).not.toContain("onclick");

    expect(body.navigation![1]).toEqual({
      id: "custom:orphan-active",
      kind: "custom",
      href: "/notes",
      label: "Notes",
      visible: true,
    });
  });

  test("strips <div><iframe srcdoc> and CSS-escaped URLs from navigation icon and activeIcon SVGs", async () => {
    const { env, authHeader } = await setupTestEnv();
    const api = createApiApp({
      getBuiltinNavItems: () => SAMPLE_BUILTINS,
    });

    const dirtyIcon =
      '<svg viewBox="0 0 24 24"><div><iframe srcdoc="<script>alert(1)</script>" sandbox="allow-scripts"></iframe></div><style>.a{fill:\\75 rl(https://evil.example/track.png)}</style><path d="M1 1"/></svg>';
    const dirtyActiveIcon =
      '<svg viewBox="0 0 24 24"><foreignObject><iframe srcdoc="x" sandbox="allow-scripts"></iframe></foreignObject><path style="background:\\75 rl(https://evil.example/a.png)" d="M2 2"/></svg>';

    const saveRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: authHeader, "Content-Type": "application/json" },
        body: JSON.stringify({
          navigation: [
            {
              id: "builtin:/",
              kind: "builtin",
              target: "/",
              visible: true,
              icon: dirtyIcon,
              activeIcon: dirtyActiveIcon,
            },
          ],
        }),
      }),
      env,
    );
    expect(saveRes.status).toBe(200);

    const getRes = await api.fetch(
      new Request("https://example.test/v1/admin/settings", {
        headers: { Authorization: authHeader },
      }),
      env,
    );
    expect(getRes.status).toBe(200);
    const body = (await getRes.json()) as AdminSettingsResponse;
    const item = body.navigation![0]!;

    expect(item.icon).toContain('<path d="M1 1"/>');
    expect(item.icon).not.toContain("<iframe");
    expect(item.icon).not.toContain("srcdoc");
    expect(item.icon).not.toContain("allow-scripts");
    expect(item.icon).not.toContain("<div");
    expect(item.icon).not.toContain("evil.example");

    expect(item.activeIcon).toContain('d="M2 2"');
    expect(item.activeIcon).not.toContain("foreignObject");
    expect(item.activeIcon).not.toContain("<iframe");
    expect(item.activeIcon).not.toContain("srcdoc");
    expect(item.activeIcon).not.toContain("evil.example");
  });

  test("normalizes group and single deduplicated divider, rejects nested group/divider and over-limit totals", async () => {
    const normalized = await normalizeNavigationConfig([
      { id: "builtin:/", kind: "builtin", target: "/", visible: true },
      { id: "custom-div-1", kind: "divider", visible: true },
      {
        id: "group:links",
        kind: "group",
        label: "  Links  ",
        labels: { "zh-CN": "链接", en: "   " },
        visible: true,
        children: [
          { id: "builtin:/friends", kind: "builtin", target: "/friends/", visible: true },
          { id: "custom:gh", kind: "custom", href: "/about/", label: "About", visible: true },
        ],
      },
      { id: "custom-div-2", kind: "divider", visible: false },
    ]);

    expect(normalized).toEqual([
      { id: "builtin:/", kind: "builtin", target: "/", visible: true },
      { id: NAV_FOLD_DIVIDER_ID, kind: "divider", visible: true },
      {
        id: "group:links",
        kind: "group",
        label: "Links",
        labels: { "zh-CN": "链接" },
        visible: true,
        children: [
          { id: "builtin:/friends", kind: "builtin", target: "/friends", visible: true },
          { id: "custom:gh", kind: "custom", href: "/about", label: "About", visible: true },
        ],
      },
    ]);

    await expect(
      normalizeNavigationConfig([
        { id: "group:empty-label", kind: "group", label: "   ", visible: true, children: [] },
      ]),
    ).rejects.toThrow();

    await expect(
      normalizeNavigationConfig([
        {
          id: "group:nested",
          kind: "group",
          label: "Nested",
          visible: true,
          children: [
            { id: "group:inner", kind: "group", label: "Inner", visible: true },
          ] as unknown as SiteNavItemConfig["children"],
        },
      ]),
    ).rejects.toThrow();

    await expect(
      normalizeNavigationConfig([
        {
          id: "group:div-child",
          kind: "group",
          label: "Bad",
          visible: true,
          children: [
            { id: NAV_FOLD_DIVIDER_ID, kind: "divider", visible: true },
          ] as unknown as SiteNavItemConfig["children"],
        },
      ]),
    ).rejects.toThrow();

    const makeChildren = (
      prefix: string,
      count: number,
    ): NonNullable<SiteNavItemConfig["children"]> =>
      Array.from({ length: count }, (_, i) => ({
        id: `${prefix}-${i}`,
        kind: "custom" as const,
        href: `/${prefix}-${i}`,
        label: `${prefix} ${i}`,
        visible: true,
      }));

    await expect(
      normalizeNavigationConfig([
        { id: "g1", kind: "group", label: "G1", visible: true, children: makeChildren("a", 21) },
      ]),
    ).rejects.toThrow();

    await expect(
      normalizeNavigationConfig([
        { id: "g1", kind: "group", label: "G1", visible: true, children: makeChildren("a", 20) },
        { id: "g2", kind: "group", label: "G2", visible: true, children: makeChildren("b", 20) },
        { id: "g3", kind: "group", label: "G3", visible: true, children: makeChildren("c", 8) },
      ]),
    ).rejects.toThrow();
  });
});

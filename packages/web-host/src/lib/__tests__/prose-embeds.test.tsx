/** @jsxImportSource @openrin/jsx */
import { describe, expect, test } from "bun:test";
import type { RinD1Database } from "@openrin/contracts";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { SsrPluginHost } from "../ssr-kernel.ts";

describe("SsrPluginHost prose embeds", () => {
  test("batches loads per type, renders SSR nodes with island tracking, and strips unknown embeds", async () => {
    const batchCalls: Array<{ type: string; keys: readonly string[]; locale: string }> = [];
    const usedIslands: string[] = [];

    const downloadsPlugin = defineSsrPlugin({
      id: "downloads",
      inject: { required: ["ssr"] },
      apply(ctx) {
        const ssr = ctx.require("ssr");
        ctx.onDispose(
          ssr.addProseEmbed("download", {
            async loadBatch({ keys, locale }) {
              batchCalls.push({ type: "download", keys, locale });
              return new Map(keys.map((k) => [k, { title: `Asset ${k}` }]));
            },
            render({ key, data, renderIsland }) {
              const map = data as Map<string, { title: string }> | undefined;
              const item = map?.get(key);
              if (!item) return null;
              return (
                <div class="rin-download-card">
                  <span>{item.title}</span>
                  {renderIsland({ name: "downloads:downloads", props: { key } }) as never}
                </div>
              );
            },
          }),
        );
      },
    });

    const host = new SsrPluginHost([{ id: "downloads", load: () => downloadsPlugin }]);
    await host.reconcile({ downloads: true });

    const html = [
      "<p>Intro</p>",
      '<div class="rin-embed" data-rin-embed="download" data-rin-embed-key="cli"></div>',
      '<div class="rin-embed" data-rin-embed="download" data-rin-embed-key="cli"></div>',
      '<div class="rin-embed" data-rin-embed="download" data-rin-embed-key="missing"></div>',
      '<div class="rin-embed" data-rin-embed="poll" data-rin-embed-key="disabled"></div>',
    ].join("");

    const loaded = await host.loadProseEmbeds(html, {
      db: {} as RinD1Database,
      locale: "zh-CN",
    });

    expect(batchCalls).toEqual([{ type: "download", keys: ["cli", "missing"], locale: "zh-CN" }]);

    const out = host.renderProseEmbeds(html, loaded, {
      site: {},
      model: {},
      renderIsland: ({ name }) => {
        usedIslands.push(name);
        return <span data-island={name} />;
      },
    });

    expect(out).toContain("Asset cli");
    expect(out).toContain("Asset missing");
    expect(out).not.toContain('data-rin-embed="poll"');
    expect(usedIslands).toEqual([
      "downloads:downloads",
      "downloads:downloads",
      "downloads:downloads",
    ]);
  });

  test("fast-paths HTML without data-rin-embed= and isolates provider errors", async () => {
    const brokenPlugin = defineSsrPlugin({
      id: "broken",
      inject: { required: ["ssr"] },
      apply(ctx) {
        const ssr = ctx.require("ssr");
        ctx.onDispose(
          ssr.addProseEmbed("broken", {
            loadBatch() {
              throw new Error("boom load");
            },
            render() {
              throw new Error("boom render");
            },
          }),
        );
      },
    });

    const host = new SsrPluginHost([{ id: "broken", load: () => brokenPlugin }]);
    await host.reconcile({ broken: true });

    expect(
      await host.loadProseEmbeds("<p>Plain HTML</p>", {
        db: {} as RinD1Database,
        locale: "en",
      }),
    ).toBeNull();

    const embedHtml =
      '<p>A</p><div class="rin-embed" data-rin-embed="broken" data-rin-embed-key="x"></div><p>B</p>';
    const loaded = await host.loadProseEmbeds(embedHtml, {
      db: {} as RinD1Database,
      locale: "en",
    });
    const out = host.renderProseEmbeds(embedHtml, loaded, {
      site: {},
      model: {},
      renderIsland: () => null,
    });
    expect(out).toBe("<p>A</p><p>B</p>");
  });

  test("resolveProseEmbedsHtml reuses warm site cache and forwards full effectiveSite", async () => {
    const { captureCacheVersion, invalidateIsolateCaches, setWarmSite } = await import(
      "../isolate-cache.ts"
    );
    const { resolveProseEmbedsHtml } = await import("../render-context.ts");
    const { getWorkerAppConfig, setWorkerAppConfig } = await import("../../runtime-config.ts");

    invalidateIsolateCaches();
    let prevConfig: ReturnType<typeof getWorkerAppConfig> | null = null;
    try {
      prevConfig = getWorkerAppConfig();
    } catch {
      prevConfig = null;
    }

    const captured: { site: Record<string, unknown> | null } = { site: null };
    const siteAwarePlugin = defineSsrPlugin({
      id: "site-aware-embed",
      inject: { required: ["ssr"] },
      apply(ctx) {
        const ssr = ctx.require("ssr");
        ctx.onDispose(
          ssr.addProseEmbed("badge", {
            loadBatch: async ({ keys }) => new Map(keys.map((k) => [k, true])),
            render: ({ site }) => {
              captured.site = site as Record<string, unknown>;
              return <span>{String((site as { siteName?: string }).siteName ?? "")}</span>;
            },
          }),
        );
      },
    });

    try {
      setWorkerAppConfig({
        themes: [],
        ssrPlugins: [{ id: "site-aware-embed", load: () => siteAwarePlugin }],
        serverPlugins: [],
        forcedModuleIds: ["site-aware-embed"],
      } as never);

      setWarmSite(
        {
          siteName: "WarmBlog",
          siteDescription: "",
          siteAvatar: "",
          initialized: true,
          cacheEpoch: 1,
          pageSize: 10,
          i18n: { defaultLocale: "en", enabledLocales: ["en"], showUntranslatedInList: true },
          modules: { "site-aware-embed": true },
          publicSettings: { demo: { enabled: true } },
          themeSettings: {},
        } as never,
        captureCacheVersion(),
      );

      let dbQueries = 0;
      const mockDb = {
        prepare: () => {
          dbQueries += 1;
          throw new Error("Should not hit D1 when warm site is cached");
        },
      } as unknown as RinD1Database;

      const host = new SsrPluginHost([{ id: "site-aware-embed", load: () => siteAwarePlugin }]);
      const out = await resolveProseEmbedsHtml(
        { DB: mockDb } as never,
        mockDb,
        '<div class="rin-embed" data-rin-embed="badge" data-rin-embed-key="x"></div>',
        { locale: "en" },
        host,
      );
      expect(dbQueries).toBe(0);
      expect(out).toContain("WarmBlog");
      expect(captured.site?.siteName).toBe("WarmBlog");
      expect(captured.site?.publicSettings).toEqual({ demo: { enabled: true } });
    } finally {
      invalidateIsolateCaches();
      if (prevConfig) setWorkerAppConfig(prevConfig);
    }
  });
});

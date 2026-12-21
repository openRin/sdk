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
});

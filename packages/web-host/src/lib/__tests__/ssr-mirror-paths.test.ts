import { describe, expect, test } from "bun:test";
import type { RinD1Database } from "@openrin/contracts/lite";
import { defineSsrPlugin, type SsrMirrorPathsContext } from "@openrin/plugin-kernel/ssr";
import { SsrPluginHost } from "../ssr-kernel.ts";

const stubDb = {} as RinD1Database;
const baseCtx: SsrMirrorPathsContext = {
  db: stubDb,
  site: { siteName: "Rin" },
  locales: ["en", "zh-CN"],
  defaultLocale: "en",
};

describe("SsrPluginHost.collectMirrorPaths", () => {
  test("collects, normalizes, deduplicates, filters by pluginId, and isolates errors", async () => {
    const ssrHost = new SsrPluginHost([
      {
        id: "moments",
        defaultEnabled: true,
        load: () =>
          defineSsrPlugin({
            id: "moments",
            inject: ["ssr"],
            apply(ctx) {
              const ssr = ctx.require("ssr");
              ssr.addPage({
                id: "moments",
                match: () => null,
                load: async () => null,
                render: () => null,
                mirrorPaths: () => ["/moments/", "/moments", "invalid-relative", "  /   "],
              });
            },
          }),
      },
      {
        id: "entries",
        defaultEnabled: true,
        load: () =>
          defineSsrPlugin({
            id: "entries",
            inject: ["ssr"],
            apply(ctx) {
              const ssr = ctx.require("ssr");
              ssr.addPage({
                id: "entries:detail",
                match: () => null,
                load: async () => null,
                render: () => null,
                mirrorPaths: async ({ locales }) => [
                  "/posts/hello/",
                  ...locales.map((l) => `/${l}/posts/hello`),
                ],
              });
              ssr.addPage({
                id: "custom-archive-page",
                pluginId: "entries",
                match: () => null,
                load: async () => null,
                render: () => null,
                mirrorPaths: () => ["/archive///", "/moments"],
              });
              ssr.addPage({
                id: "entries:no-hook",
                match: () => null,
                load: async () => null,
                render: () => null,
              });
            },
          }),
      },
      {
        id: "broken",
        defaultEnabled: true,
        load: () =>
          defineSsrPlugin({
            id: "broken",
            inject: ["ssr"],
            apply(ctx) {
              const ssr = ctx.require("ssr");
              ssr.addPage({
                id: "broken:page",
                match: () => null,
                load: async () => null,
                render: () => null,
                mirrorPaths: async () => {
                  throw new Error("boom");
                },
              });
            },
          }),
      },
      {
        id: "disabled",
        defaultEnabled: false,
        load: () =>
          defineSsrPlugin({
            id: "disabled",
            inject: ["ssr"],
            apply(ctx) {
              const ssr = ctx.require("ssr");
              ssr.addPage({
                id: "disabled",
                match: () => null,
                load: async () => null,
                render: () => null,
                mirrorPaths: () => ["/should-not-appear"],
              });
            },
          }),
      },
    ]);

    await ssrHost.reconcile({
      moments: true,
      entries: true,
      broken: true,
      disabled: false,
    });

    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      const all = await ssrHost.collectMirrorPaths(baseCtx);
      expect(new Set(all)).toEqual(
        new Set([
          "/moments",
          "/",
          "/posts/hello",
          "/en/posts/hello",
          "/zh-CN/posts/hello",
          "/archive",
        ]),
      );
      expect(all.length).toBe(6);
      expect(warnings.length).toBe(1);

      const onlyMoments = await ssrHost.collectMirrorPaths(baseCtx, { pluginId: "moments" });
      expect(onlyMoments).toEqual(["/moments", "/"]);

      const onlyEntries = await ssrHost.collectMirrorPaths(baseCtx, { pluginId: "entries" });
      expect(new Set(onlyEntries)).toEqual(
        new Set(["/posts/hello", "/en/posts/hello", "/zh-CN/posts/hello", "/archive", "/moments"]),
      );
      expect(onlyEntries.length).toBe(5);

      const unknown = await ssrHost.collectMirrorPaths(baseCtx, { pluginId: "nonexistent" });
      expect(unknown).toEqual([]);
    } finally {
      console.warn = origWarn;
    }
  });
});

import { describe, expect, test } from "bun:test";
import { renderNode } from "@openrin/jsx";
import { buildAssetNodes, type WebAssetManifest } from "../asset-manifest.ts";

function makeProdManifest(overrides: Partial<WebAssetManifest> = {}): WebAssetManifest {
  return {
    mode: "prod",
    baseCss: "/assets/main-abc.css",
    themeCss: { classic: "/assets/theme-classic-abc.css" },
    pluginCss: { comments: "/assets/plugin-comments-abc.css" },
    islandsEntry: "/assets/islandsBoot-abc.js",
    enhancerEntry: "/assets/enhancer-abc.js",
    islandsPreloads: ["/assets/islandsBoot-abc.js", "/assets/shared-boot-abc.js"],
    enhancerPreloads: ["/assets/enhancer-abc.js"],
    islandPreloads: {
      comments: ["/assets/island-comments-abc.js", "/assets/dom-abc.js"],
      search: ["/assets/island-search-abc.js", "/assets/dom-abc.js"],
    },
    ...overrides,
  };
}

describe("buildAssetNodes modulepreload policy", () => {
  test("does not modulepreload lazy island chunks or dom helpers in <head>", () => {
    const manifest = makeProdManifest();
    const { headAssets, bodyEndAssets } = buildAssetNodes(
      manifest,
      "classic",
      new Set(["comments", "search"]),
      true,
      ["comments"],
    );

    const headHtml = renderNode(headAssets);
    const bodyHtml = renderNode(bodyEndAssets);

    // Eager entry assets are preloaded
    expect(headHtml).toContain('<link rel="modulepreload" href="/assets/enhancer-abc.js"/>');
    expect(headHtml).toContain('<link rel="modulepreload" href="/assets/islandsBoot-abc.js"/>');
    expect(headHtml).toContain('<link rel="modulepreload" href="/assets/shared-boot-abc.js"/>');

    // Lazy island chunks and their helpers must NEVER be modulepreloaded in <head>
    expect(headHtml).not.toContain("island-comments");
    expect(headHtml).not.toContain("island-search");
    expect(headHtml).not.toContain("dom-abc.js");

    // Entry scripts still emitted at body end
    expect(bodyHtml).toContain('src="/assets/enhancer-abc.js"');
    expect(bodyHtml).toContain('src="/assets/islandsBoot-abc.js"');
  });

  test("only preloads enhancer when no islands are used, and only islandsBoot when enhancer is not needed", () => {
    const manifest = makeProdManifest();

    const enhancerOnly = renderNode(
      buildAssetNodes(manifest, "classic", new Set(), true).headAssets,
    );
    expect(enhancerOnly).toContain('<link rel="modulepreload" href="/assets/enhancer-abc.js"/>');
    expect(enhancerOnly).not.toContain("islandsBoot");

    const islandsOnly = renderNode(
      buildAssetNodes(manifest, "classic", new Set(["comments"]), false).headAssets,
    );
    expect(islandsOnly).toContain('<link rel="modulepreload" href="/assets/islandsBoot-abc.js"/>');
    expect(islandsOnly).not.toContain("enhancer-abc.js");
    expect(islandsOnly).not.toContain("island-comments");
  });

  test("falls back to entry URLs when enhancerPreloads/islandsPreloads are absent", () => {
    const manifest = makeProdManifest({
      enhancerPreloads: undefined,
      islandsPreloads: undefined,
    });
    const headHtml = renderNode(
      buildAssetNodes(manifest, "classic", new Set(["comments"]), true).headAssets,
    );
    expect(headHtml).toContain('<link rel="modulepreload" href="/assets/enhancer-abc.js"/>');
    expect(headHtml).toContain('<link rel="modulepreload" href="/assets/islandsBoot-abc.js"/>');
    expect(headHtml).not.toContain("island-comments");
    expect(headHtml).not.toContain("dom-abc.js");
  });
});

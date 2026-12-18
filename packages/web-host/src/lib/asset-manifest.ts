import type { SsrNode } from "@openrin/jsx";
import { jsx } from "@openrin/theme-sdk/jsx-runtime";
import type { IslandName } from "../ssr/island.tsx";

declare const __RIN_ASSET_MANIFEST__: WebAssetManifest | undefined;

export interface WebAssetManifest {
  mode: "dev" | "prod";
  baseCss: string;
  themeCss: Record<string, string>;
  pluginCss?: Record<string, string>;
  islandsEntry: string;
  enhancerEntry: string;
  islandsPreloads?: string[];
  enhancerPreloads?: string[];
  islandPreloads: Record<string, string[]>;
}

const DEV_MANIFEST: WebAssetManifest = {
  mode: "dev",
  baseCss: "http://localhost:5173/src/styles/main.less",
  themeCss: {},
  islandsEntry: "http://localhost:5173/src/client/islands-boot.ts",
  enhancerEntry: "http://localhost:5173/src/client/enhancer.ts",
  islandPreloads: {},
};

export function getAssetManifest(): WebAssetManifest {
  return typeof __RIN_ASSET_MANIFEST__ !== "undefined" ? __RIN_ASSET_MANIFEST__ : DEV_MANIFEST;
}

export function buildAssetNodes(
  manifest: WebAssetManifest,
  themeId: string,
  usedIslands: ReadonlySet<IslandName>,
  needsEnhancer: boolean,
  enabledModuleIds: readonly string[] = [],
): { headAssets: SsrNode; bodyEndAssets: SsrNode } {
  const headAssets: SsrNode[] = [];
  const scripts: SsrNode[] = [];
  if (manifest.mode === "dev") {
    headAssets.push(
      jsx("script", {
        type: "module",
        "data-cfasync": "false",
        src: "http://localhost:5173/@vite/client",
      }),
    );
  }
  headAssets.push(jsx("link", { rel: "stylesheet", href: manifest.baseCss }));
  const themeCss = manifest.themeCss[themeId];
  if (themeCss) headAssets.push(jsx("link", { rel: "stylesheet", href: themeCss }));
  for (const modId of enabledModuleIds) {
    const modCss = manifest.pluginCss?.[modId];
    if (modCss) headAssets.push(jsx("link", { rel: "stylesheet", href: modCss }));
  }

  const preloads = new Set<string>();
  if (needsEnhancer) {
    if (manifest.mode === "prod") {
      const enhancerUrls =
        manifest.enhancerPreloads && manifest.enhancerPreloads.length > 0
          ? manifest.enhancerPreloads
          : [manifest.enhancerEntry];
      for (const url of enhancerUrls) preloads.add(url);
    }
    scripts.push(
      jsx("script", { type: "module", "data-cfasync": "false", src: manifest.enhancerEntry }),
    );
  }
  if (usedIslands.size > 0) {
    if (manifest.mode === "prod") {
      const islandBootUrls =
        manifest.islandsPreloads && manifest.islandsPreloads.length > 0
          ? manifest.islandsPreloads
          : [manifest.islandsEntry];
      for (const url of islandBootUrls) preloads.add(url);
    }
    scripts.push(
      jsx("script", { type: "module", "data-cfasync": "false", src: manifest.islandsEntry }),
    );
  }
  for (const href of preloads) {
    headAssets.push(jsx("link", { rel: "modulepreload", href }));
  }
  return { headAssets, bodyEndAssets: scripts.length ? scripts : null };
}

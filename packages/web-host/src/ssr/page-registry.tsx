/** @jsxImportSource @openrin/jsx */
import { raw, type SsrNode } from "@openrin/jsx";
import type { ThemeBaseSlots, ThemeRenderContext } from "@openrin/theme-sdk";
import { buildAssetNodes, getAssetManifest } from "../lib/asset-manifest.ts";
import type { LoadedRoute } from "../lib/route-loader.ts";
import { HeaderActions } from "./components/HeaderActions.tsx";
import { createIslandTracker } from "./island.tsx";

type RouteMode = LoadedRoute["mode"];
type RouteOf<M extends RouteMode> = Extract<LoadedRoute, { mode: M }>;

interface PageRenderer<M extends RouteMode> {
  prepare?: (route: RouteOf<M>, slots: ThemeBaseSlots, bodyEndNodes: SsrNode[]) => boolean;
  render: (
    route: RouteOf<M>,
    slots: ThemeBaseSlots,
    render: ThemeRenderContext,
    url: URL,
    renderIsland: ReturnType<typeof createIslandTracker>["renderIsland"],
  ) => SsrNode;
}

const PAGE_RENDERERS: { [M in RouteMode]: PageRenderer<M> } = {
  plugin: {
    prepare(route, _slots, bodyEndNodes) {
      const { def, loaded } = route.pluginPage;
      const siteRecord = route.siteViewModel as unknown as Record<string, unknown>;
      const prepared = Boolean(def.prepare?.(loaded.data, siteRecord, bodyEndNodes));
      const enhanced = Boolean(def.needsEnhancer?.(loaded.data, siteRecord));
      return prepared || enhanced;
    },
    render: (route, slots, render, url, renderIsland) => {
      const siteRecord = route.siteViewModel as unknown as Record<string, unknown>;
      const rawModel =
        route.pluginPage.loaded.slotModel ??
        (route.pluginPage.loaded.data && typeof route.pluginPage.loaded.data === "object"
          ? (route.pluginPage.loaded.data as Record<string, unknown>)
          : {});
      return route.pluginPage.def.render({
        data: route.pluginPage.loaded.data,
        theme: route.theme as unknown as Record<string, unknown>,
        site: siteRecord,
        render: render as unknown as Record<string, unknown>,
        slots: slots as unknown as Record<string, unknown>,
        renderIsland: renderIsland as never,
        url,
        renderProseEmbeds: (html, loaded, model) =>
          route.ssrHost.renderProseEmbeds(html, loaded, {
            site: siteRecord,
            model: model ?? { site: siteRecord, ...rawModel },
            renderIsland: renderIsland as never,
          }),
      }) as SsrNode;
    },
  },
  not_found: {
    render: (route, slots, render, url) =>
      route.theme.pages.NotFound({
        model: { site: route.siteViewModel, path: url.pathname },
        slots,
        render,
      }),
  },
};

function dispatchPage<M extends RouteMode>(
  renderer: PageRenderer<M>,
  route: RouteOf<M>,
  url: URL,
): SsrNode {
  const { siteViewModel: site, theme, ssrHost } = route;
  const { used, renderIsland } = createIslandTracker();

  const pluginPage = "pluginPage" in route ? route.pluginPage : undefined;
  const pluginDef = pluginPage?.def;
  const pluginLoaded = pluginPage?.loaded;
  const effectiveMode = pluginDef?.mode ?? route.mode;
  const rawSlotModel =
    pluginLoaded?.slotModel ??
    (pluginLoaded?.data && typeof pluginLoaded.data === "object"
      ? (pluginLoaded.data as Record<string, unknown>)
      : {});
  const slotModel: Record<string, unknown> = {
    site: site as unknown as Record<string, unknown>,
    ...rawSlotModel,
  };
  const slotCtx = {
    mode: effectiveMode,
    url,
    site: site as unknown as Record<string, unknown>,
    model: slotModel,
    renderIsland: renderIsland as never,
    config: {},
  };

  const declaredSlots = pluginDef?.slots ?? [];
  const headerSlot = ssrHost.renderSlot("header:actions", slotCtx);
  const pageBannerSlot = ssrHost.renderSlot("page:banner", slotCtx);
  const pageBeforeMainSlot = ssrHost.renderSlot("page:before-main", slotCtx);
  const pageSidebarLeftSlot = ssrHost.renderSlot("page:sidebar-left", slotCtx);
  const pageSidebarRightSlot = ssrHost.renderSlot("page:sidebar-right", slotCtx);
  const pageAfterMainSlot = ssrHost.renderSlot("page:after-main", slotCtx);
  const footerExtraSlot = ssrHost.renderSlot("footer:extra", slotCtx);

  const extraSlots: Record<string, SsrNode> = {};
  const globalLayoutSlotPairs = [
    ["page:banner", pageBannerSlot],
    ["page:before-main", pageBeforeMainSlot],
    ["page:sidebar-left", pageSidebarLeftSlot],
    ["page:sidebar-right", pageSidebarRightSlot],
    ["page:after-main", pageAfterMainSlot],
    ["footer:extra", footerExtraSlot],
  ] as const;
  let globalLayoutNeedsEnhancer = false;
  for (const [slotName, rendered] of globalLayoutSlotPairs) {
    if (rendered.needsEnhancer) globalLayoutNeedsEnhancer = true;
    if (rendered.nodes.length > 0) {
      extraSlots[slotName] = rendered.nodes;
    }
  }

  let extraNeedsEnhancer = false;
  for (const slotName of declaredSlots) {
    if (slotName in extraSlots) continue;
    const rendered = ssrHost.renderSlot(slotName, slotCtx);
    if (rendered.needsEnhancer) extraNeedsEnhancer = true;
    if (rendered.nodes.length > 0) {
      extraSlots[slotName] = rendered.nodes;
    }
  }
  const headExtraSlot = ssrHost.renderSlot("head:extra", slotCtx);
  const bodyEndSlot = ssrHost.renderSlot("body:end", slotCtx);
  const headExtraNodes: SsrNode[] = [...headExtraSlot.nodes];
  const customHeadHtml = route.site?.siteHead;
  if (customHeadHtml?.trim()) {
    headExtraNodes.push(raw(customHeadHtml));
  }

  const slots: ThemeBaseSlots = {
    headerActions: (
      <>
        <HeaderActions site={site} showThemeToggle={!theme.builtInThemeToggle} />
        {headerSlot.nodes}
      </>
    ),
    extra: Object.keys(extraSlots).length > 0 ? extraSlots : undefined,
  };

  const bodyEndNodes: SsrNode[] = [...bodyEndSlot.nodes];
  const baseEnhancer = renderer.prepare?.(route, slots, bodyEndNodes) ?? false;
  const triggerEnhancer = ssrHost.checkEnhancerTriggers({
    mode: effectiveMode,
    model: slotModel,
    site: site as unknown as Record<string, unknown>,
  });
  const needsEnhancer =
    baseEnhancer ||
    triggerEnhancer ||
    headerSlot.needsEnhancer ||
    globalLayoutNeedsEnhancer ||
    extraNeedsEnhancer ||
    headExtraSlot.needsEnhancer ||
    bodyEndSlot.needsEnhancer;

  const activePluginIds = Object.entries(site.modules)
    .filter(([, enabled]) => Boolean(enabled))
    .map(([id]) => id);

  const manifest = getAssetManifest();
  const buildRenderContext = (): ThemeRenderContext => ({
    origin: url.origin,
    pathname: url.pathname,
    ...buildAssetNodes(manifest, theme.id, used, needsEnhancer, activePluginIds),
    headExtra: headExtraNodes.length > 0 ? headExtraNodes : undefined,
    pageBanner: pageBannerSlot.nodes.length > 0 ? pageBannerSlot.nodes : undefined,
    pageBeforeMain: pageBeforeMainSlot.nodes.length > 0 ? pageBeforeMainSlot.nodes : undefined,
    pageSidebarLeft: pageSidebarLeftSlot.nodes.length > 0 ? pageSidebarLeftSlot.nodes : undefined,
    pageSidebarRight:
      pageSidebarRightSlot.nodes.length > 0 ? pageSidebarRightSlot.nodes : undefined,
    pageAfterMain: pageAfterMainSlot.nodes.length > 0 ? pageAfterMainSlot.nodes : undefined,
    footerExtra: footerExtraSlot.nodes.length > 0 ? footerExtraSlot.nodes : undefined,
    bodyEndExtra: bodyEndNodes.length > 0 ? bodyEndNodes : undefined,
  });

  const islandsBeforeRender = used.size;
  let rendered = renderer.render(route, slots, buildRenderContext(), url, renderIsland);
  if (used.size > islandsBeforeRender) {
    rendered = renderer.render(route, slots, buildRenderContext(), url, renderIsland);
  }
  return rendered;
}

export function renderThemeRoute(url: URL, route: LoadedRoute): SsrNode {
  const renderer = PAGE_RENDERERS[route.mode] as PageRenderer<typeof route.mode>;
  return dispatchPage(renderer, route, url);
}

/** @jsxImportSource @openrin/jsx */
import { describe, expect, test } from "bun:test";
import { renderHtmlDocument } from "@openrin/jsx";
import { defineSsrPlugin, type SsrPageRenderContext } from "@openrin/plugin-kernel/ssr";
import { defineTheme, PageSlotFrame } from "@openrin/theme-sdk";
import type { LoadedRoute } from "../../lib/route-loader.ts";
import { SsrPluginHost } from "../../lib/ssr-kernel.ts";
import { renderThemeRoute } from "../page-registry.tsx";

describe("Universal SSR slots in page-registry", () => {
  test("renders global layout slots onto ThemeRenderContext and slots.extra", async () => {
    const ssrHost = new SsrPluginHost([
      {
        id: "ads-plugin",
        defaultEnabled: true,
        load: async () =>
          defineSsrPlugin({
            id: "ads-plugin",
            inject: { required: ["ssr"] },
            apply(ctx) {
              const ssr = ctx.require("ssr");
              ssr.addSlot("page:banner", () => <span>SiteBanner</span>);
              ssr.addSlot("page:before-main", ({ mode }) =>
                mode === "home" ? <span>TopAd</span> : null,
              );
              ssr.addSlot("page:sidebar-left", () => <span>LeftAd</span>);
              ssr.addSlot("page:sidebar-right", () => <span>RightAd</span>);
              ssr.addSlot("page:after-main", () => <span>BottomAd</span>);
              ssr.addSlot("footer:extra", () => <span>FooterBadge</span>);
            },
          }),
      },
    ]);
    await ssrHost.reconcile({ "ads-plugin": true });

    const theme = defineTheme({
      id: "test-theme",
      name: "Test",
      version: "1.0.0",
      description: "Test",
      settingsSchema: [],
      Layout: ({ render, children }) => (
        <html lang="en">
          <body>
            {render.pageBanner ? <div class="rin-slot-banner">{render.pageBanner}</div> : null}
            <main>
              <PageSlotFrame render={render}>{children}</PageSlotFrame>
            </main>
            <footer>{render.footerExtra}</footer>
          </body>
        </html>
      ),
      pages: {
        NotFound: ({ render }) => render.pathname,
      },
    });

    const route = {
      mode: "plugin",
      theme,
      ssrHost,
      siteViewModel: {
        siteName: "Rin",
        siteDescription: "",
        siteAvatar: "",
        initialized: true,
        embeddedAdminEnabled: false,
        locale: "en",
        defaultLocale: "en",
        enabledLocales: ["en"],
        localeLinks: [],
        navItems: [],
        modules: { "ads-plugin": true },
        themeSettings: {},
        t: (k: string) => k,
      },
      pluginPage: {
        def: {
          id: "home",
          mode: "home",
          match: () => ({}),
          load: async () => ({ data: {} }),
          render: ({ theme: t, site, render, slots }: SsrPageRenderContext) => {
            const Layout = (t as unknown as typeof theme).Layout;
            return (
              <Layout site={site as never} render={render as never}>
                <article
                  data-has-extra={String(
                    Boolean((slots.extra as Record<string, unknown>)?.["page:sidebar-left"]),
                  )}
                >
                  MainContent
                </article>
              </Layout>
            );
          },
        },
        loaded: { data: {} },
      },
    } as unknown as LoadedRoute;

    const html = renderHtmlDocument(renderThemeRoute(new URL("https://rin.example/"), route));
    expect(html).toContain('<div class="rin-slot-banner"><span>SiteBanner</span></div>');
    expect(html).toContain("<span>TopAd</span>");
    expect(html).toContain("<span>LeftAd</span>");
    expect(html).toContain("<span>RightAd</span>");
    expect(html).toContain("<span>BottomAd</span>");
    expect(html).toContain("<footer><span>FooterBadge</span></footer>");
    expect(html).toContain('data-has-extra="true"');
  });

  test("injects site.siteHead verbatim into render.headExtra alongside plugin head:extra slots", async () => {
    const ssrHost = new SsrPluginHost([
      {
        id: "seo-plugin",
        defaultEnabled: true,
        load: async () =>
          defineSsrPlugin({
            id: "seo-plugin",
            inject: { required: ["ssr"] },
            apply(ctx) {
              const ssr = ctx.require("ssr");
              ssr.addSlot("head:extra", () => <meta name="plugin-seo" content="enabled" />);
            },
          }),
      },
    ]);
    await ssrHost.reconcile({ "seo-plugin": true });

    const theme = defineTheme({
      id: "head-test-theme",
      name: "Head Test",
      version: "1.0.0",
      description: "Test",
      settingsSchema: [],
      Layout: ({ render, children }) => (
        <html lang="en">
          <head>{render.headExtra}</head>
          <body>{children}</body>
        </html>
      ),
      pages: {
        NotFound: ({ model, render }) => (
          <html lang="en">
            <head>{render.headExtra}</head>
            <body>Not found: {model.path}</body>
          </html>
        ),
      },
    });

    const customHead = [
      '<meta name="google-site-verification" content="verify-123" />',
      '<script defer src="https://analytics.example.test/p.js"></script>',
    ].join("\n");

    const makeRoute = (siteHead: string) =>
      ({
        mode: "not_found",
        theme,
        ssrHost,
        site: {
          siteHead,
        },
        siteViewModel: {
          siteName: "Rin",
          siteDescription: "",
          siteAvatar: "",
          initialized: true,
          embeddedAdminEnabled: false,
          locale: "en",
          defaultLocale: "en",
          enabledLocales: ["en"],
          localeLinks: [],
          navItems: [],
          modules: { "seo-plugin": true },
          themeSettings: {},
          t: (k: string) => k,
        },
      }) as unknown as LoadedRoute;

    const htmlWithHead = renderHtmlDocument(
      renderThemeRoute(new URL("https://rin.example/missing"), makeRoute(customHead)),
    );
    expect(htmlWithHead).toContain('<meta name="plugin-seo" content="enabled"/>');
    expect(htmlWithHead).toContain('<meta name="google-site-verification" content="verify-123" />');
    expect(htmlWithHead).toContain(
      '<script defer src="https://analytics.example.test/p.js"></script>',
    );
    const headInner = htmlWithHead.match(/<head>([\s\S]*?)<\/head>/)?.[1] ?? "";
    expect(headInner).toContain('name="plugin-seo"');
    expect(headInner).toContain('name="google-site-verification"');

    // Whitespace-only siteHead appends nothing beyond plugin slot nodes
    const htmlBlankHead = renderHtmlDocument(
      renderThemeRoute(new URL("https://rin.example/missing"), makeRoute("   \n\t  ")),
    );
    expect(htmlBlankHead).toContain('<head><meta name="plugin-seo" content="enabled"/></head>');
  });
});

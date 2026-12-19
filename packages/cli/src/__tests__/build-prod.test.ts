import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildAdmin } from "../commands/build-admin.ts";
import {
  buildWeb,
  formatClientHeaders,
  injectAdminProsePreviewMeta,
  isSharedRuntimeHelperModule,
} from "../commands/build-web.ts";
import {
  stripLegacyKatexFonts,
  stripLegacyKatexFontUrls,
  stripMermaidElkLayout,
  stripMermaidElkLayoutCode,
} from "../lib/vite-prod.ts";

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...collectFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

describe("production build optimizations", () => {
  test("stripLegacyKatexFontUrls keeps woff2 and strips woff/ttf with valid CSS", () => {
    const minSnippet =
      '@font-face{font-display:block;font-family:KaTeX_AMS;font-style:normal;font-weight:400;src:url(fonts/KaTeX_AMS-Regular.woff2) format("woff2"),url(fonts/KaTeX_AMS-Regular.woff) format("woff"),url(fonts/KaTeX_AMS-Regular.ttf) format("truetype")}';
    expect(stripLegacyKatexFontUrls(minSnippet)).toBe(
      '@font-face{font-display:block;font-family:KaTeX_AMS;font-style:normal;font-weight:400;src:url(fonts/KaTeX_AMS-Regular.woff2) format("woff2")}',
    );

    const prettySnippet = `@font-face {
  font-family: "KaTeX_Main";
  src: url(fonts/KaTeX_Main-Regular.woff2) format("woff2"), url(fonts/KaTeX_Main-Regular.woff) format("woff"), url(fonts/KaTeX_Main-Regular.ttf) format("truetype");
  font-weight: normal;
}`;
    expect(stripLegacyKatexFontUrls(prettySnippet)).toBe(`@font-face {
  font-family: "KaTeX_Main";
  src: url(fonts/KaTeX_Main-Regular.woff2) format("woff2");
  font-weight: normal;
}`);

    const legacyFirst =
      '@font-face{font-family:KaTeX_Test;src:url("fonts/a.ttf") format("truetype"),url("fonts/a.woff2") format("woff2");}';
    expect(stripLegacyKatexFontUrls(legacyFirst)).toBe(
      '@font-face{font-family:KaTeX_Test;src:url("fonts/a.woff2") format("woff2");}',
    );
  });

  test("stripLegacyKatexFonts plugin only transforms katex css modules", () => {
    const plugin = stripLegacyKatexFonts();
    const transform = plugin.transform as (
      code: string,
      id: string,
    ) => { code: string; map: null } | null;

    const css =
      '@font-face{src:url(fonts/KaTeX_AMS-Regular.woff2) format("woff2"),url(fonts/KaTeX_AMS-Regular.woff) format("woff"),url(fonts/KaTeX_AMS-Regular.ttf) format("truetype")}';
    expect(transform(css, "/app/src/main.css")).toBeNull();
    const res = transform(css, "/node_modules/katex/dist/katex.min.css?used");
    expect(res).not.toBeNull();
    expect(res?.code).toContain(".woff2)");
    expect(res?.code).not.toContain(".woff)");
    expect(res?.code).not.toContain(".ttf)");
  });

  test("stripMermaidElkLayout removes elk dynamic import from mermaid.core chunks only", () => {
    const sample = `
var ELK_ALGORITHMS = ["elk.layered", "elk.rectpacking"];
var elkLayoutLoaders = /* @__PURE__ */ __name(() => {
  const loader = /* @__PURE__ */ __name(async () => await import("./elk-O5DQBFGD.mjs"), "loader");
  return [
    { name: "elk", loader, algorithm: "elk.layered" },
    ...ELK_ALGORITHMS.map((algorithm) => ({ name: algorithm, loader, algorithm }))
  ];
}, "elkLayoutLoaders");
var registerDefaultLayoutLoaders = /* @__PURE__ */ __name(() => {
  registerLayoutLoaders([{ name: "dagre", loader: () => import("./dagre.mjs") }, ...elkLayoutLoaders()]);
}, "registerDefaultLayoutLoaders");
`;
    const stripped = stripMermaidElkLayoutCode(sample);
    expect(stripped).toContain("var elkLayoutLoaders = () => [];");
    expect(stripped).not.toContain("elk-O5DQBFGD.mjs");
    expect(stripped).toContain("dagre.mjs");
    expect(stripped).toContain("...elkLayoutLoaders()");

    const plugin = stripMermaidElkLayout();
    const transform = plugin.transform as (
      code: string,
      id: string,
    ) => { code: string; map: null } | null;

    expect(transform(sample, "/app/src/mermaid.mjs")).toBeNull();
    expect(
      transform(sample, "/node_modules/mermaid/dist/chunks/mermaid.esm/chunk-CCCEAJ67.mjs"),
    ).toBeNull();
    const res = transform(
      sample,
      "/node_modules/mermaid/dist/chunks/mermaid.core/chunk-A2MGBORI.mjs?v=1",
    );
    expect(res).not.toBeNull();
    expect(res?.code).not.toContain("elk-O5DQBFGD.mjs");
    expect(res?.code).toContain("var elkLayoutLoaders = () => [];");
  });

  test("buildAdmin and buildWeb stay in production mode even when NODE_ENV=development", async () => {
    const sdkRoot = resolve(import.meta.dir, "../../../..");
    const ws = mkdtempSync(join(tmpdir(), "rin-prod-build-test-"));
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      mkdirSync(resolve(ws, "node_modules/@openrin"), { recursive: true });
      symlinkSync(resolve(sdkRoot, "node_modules/vue"), resolve(ws, "node_modules/vue"), "dir");
      symlinkSync(
        resolve(sdkRoot, "packages/jsx"),
        resolve(ws, "node_modules/@openrin/jsx"),
        "dir",
      );
      const genDir = resolve(ws, ".rin/generated");
      mkdirSync(genDir, { recursive: true });

      // Minimal Admin Vue app fixture
      await Bun.write(
        resolve(genDir, "admin-index.html"),
        '<!doctype html><html><body><div id="app"></div><script type="module" src="./admin-entry.ts"></script></body></html>\n',
      );
      await Bun.write(
        resolve(genDir, "App.vue"),
        `<script setup lang="ts">
const label = "prod-check";
</script>
<template><main>{{ label }}</main></template>
`,
      );
      await Bun.write(
        resolve(genDir, "admin-entry.ts"),
        `import { createApp } from "vue";
import App from "./App.vue";
createApp(App).mount("#app");
`,
      );

      // Minimal Web client + KaTeX CSS + JSX worker fixture
      const katexCssPath = resolve(
        sdkRoot,
        "packages/web-host/node_modules/katex/dist/katex.min.css",
      );
      await Bun.write(resolve(genDir, "main.less"), "body { margin: 0; }\n");
      await Bun.write(
        resolve(genDir, "enhancer.ts"),
        `import ${JSON.stringify(katexCssPath)};\nconsole.log("core");\n`,
      );
      await Bun.write(resolve(genDir, "islands-boot.ts"), 'console.log("islands");\n');
      await Bun.write(
        resolve(genDir, "plugin-assets.json"),
        JSON.stringify({ themes: {}, modules: {}, islands: {} }),
      );
      mkdirSync(resolve(ws, "src"), { recursive: true });
      await Bun.write(
        resolve(ws, "src/view.tsx"),
        `export function Page() {
  return <div class="ok">hello</div>;
}
`,
      );
      await Bun.write(
        resolve(genDir, "worker-entry.ts"),
        `import { renderHtmlDocument } from "@openrin/jsx";
import { Page } from "../../src/view.tsx";
export default {
  fetch() {
    return new Response(renderHtmlDocument(Page()));
  },
};
`,
      );
      await Bun.write(
        resolve(ws, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            jsx: "react-jsx",
            jsxImportSource: "@openrin/jsx",
          },
        }),
      );
      await Bun.write(resolve(ws, "wrangler.jsonc"), '{ "name": "prod-build-test" }\n');

      await buildAdmin(ws);
      expect(process.env.NODE_ENV).toBe("development");

      const adminFiles = collectFiles(resolve(ws, ".rin/dist/admin")).filter((f) =>
        f.endsWith(".js"),
      );
      expect(adminFiles.length).toBeGreaterThan(0);
      const adminJs = adminFiles.map((f) => readFileSync(f, "utf8")).join("\n");
      expect(adminJs).not.toContain("@vue/devtools-kit");
      expect(adminJs).not.toContain("App.vue");
      expect(adminJs).not.toContain(ws);

      await buildWeb(ws);
      expect(process.env.NODE_ENV).toBe("development");

      const clientFiles = collectFiles(resolve(ws, ".rin/dist/web/client"));
      const woff2Files = clientFiles.filter((f) => f.endsWith(".woff2"));
      const legacyFontFiles = clientFiles.filter((f) => f.endsWith(".woff") || f.endsWith(".ttf"));
      expect(woff2Files.length).toBeGreaterThan(0);
      expect(legacyFontFiles).toEqual([]);

      const clientHeaders = readFileSync(resolve(ws, ".rin/dist/web/client/_headers"), "utf8");
      expect(clientHeaders).toBe(formatClientHeaders(true));
      expect(clientHeaders).toContain(
        "/assets/*\n  Cache-Control: public, max-age=31536000, immutable",
      );
      expect(clientHeaders).toContain(
        "/fonts/*\n  Cache-Control: public, max-age=31536000, immutable",
      );
      expect(clientHeaders).toContain(
        "/admin/assets/*\n  Cache-Control: public, max-age=31536000, immutable",
      );
      expect(clientHeaders).toContain("/admin/\n  Cache-Control: no-cache, must-revalidate");
      expect(clientHeaders).toContain(
        "/admin/index.html\n  Cache-Control: no-cache, must-revalidate",
      );
      expect(clientHeaders).not.toContain("/admin/*");

      const serverFiles = collectFiles(resolve(ws, ".rin/dist/web/server")).filter((f) =>
        f.endsWith(".js"),
      );
      expect(serverFiles.length).toBeGreaterThan(0);
      const serverJs = serverFiles.map((f) => readFileSync(f, "utf8")).join("\n");
      expect(serverJs).not.toContain("jsxDEV");
      expect(serverJs).not.toContain("jsx-dev-runtime");
      expect(serverJs).not.toContain(ws);
    } finally {
      if (prevNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = prevNodeEnv;
      }
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("buildWeb emits Workers Static Assets _headers even without adminDistDir", async () => {
    const sdkRoot = resolve(import.meta.dir, "../../../..");
    const ws = mkdtempSync(join(tmpdir(), "rin-web-headers-test-"));
    try {
      mkdirSync(resolve(ws, "node_modules/@openrin"), { recursive: true });
      symlinkSync(
        resolve(sdkRoot, "packages/jsx"),
        resolve(ws, "node_modules/@openrin/jsx"),
        "dir",
      );
      const genDir = resolve(ws, ".rin/generated");
      mkdirSync(genDir, { recursive: true });
      await Bun.write(resolve(genDir, "main.less"), "body { margin: 0; }\n");
      await Bun.write(resolve(genDir, "enhancer.ts"), 'console.log("enhancer");\n');
      await Bun.write(resolve(genDir, "islands-boot.ts"), 'console.log("islands");\n');
      await Bun.write(
        resolve(genDir, "plugin-assets.json"),
        JSON.stringify({ themes: {}, modules: {}, islands: {} }),
      );
      await Bun.write(
        resolve(genDir, "worker-entry.ts"),
        `export default { fetch() { return new Response("ok"); } };\n`,
      );
      await Bun.write(resolve(ws, "wrangler.jsonc"), '{ "name": "web-headers-test" }\n');

      expect(existsSync(resolve(ws, ".rin/dist/admin"))).toBe(false);
      await buildWeb(ws);

      const headersPath = resolve(ws, ".rin/dist/web/client/_headers");
      expect(existsSync(headersPath)).toBe(true);
      const clientHeaders = readFileSync(headersPath, "utf8");
      expect(clientHeaders).toBe(formatClientHeaders(false));
      expect(clientHeaders).toContain(
        "/assets/*\n  Cache-Control: public, max-age=31536000, immutable",
      );
      expect(clientHeaders).toContain(
        "/fonts/*\n  Cache-Control: public, max-age=31536000, immutable",
      );
      expect(clientHeaders).not.toContain("/admin/");
      expect(clientHeaders).not.toContain("/admin/*");
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("injectAdminProsePreviewMeta injects meta once and leaves html unchanged when empty", () => {
    const html = "<!doctype html><html><head><title>Rin Admin</title></head><body></body></html>";
    expect(injectAdminProsePreviewMeta(html, "")).toBe(html);
    const injected = injectAdminProsePreviewMeta(html, "/assets/prose-preview-abc.js");
    expect(injected).toContain(
      '<meta name="rin-prose-preview" content="/assets/prose-preview-abc.js" />',
    );
    expect(injected.indexOf("rin-prose-preview")).toBeLessThan(injected.indexOf("</head>"));
    expect(injectAdminProsePreviewMeta(injected, "/assets/prose-preview-other.js")).toBe(injected);
  });

  test("isSharedRuntimeHelperModule groups tiny helpers and excludes heavy or lazy chunks", () => {
    expect(isSharedRuntimeHelperModule("/repo/packages/core/src/features.ts")).toBe(true);
    expect(isSharedRuntimeHelperModule("/repo/packages/db/src/index.ts")).toBe(true);
    expect(isSharedRuntimeHelperModule("/repo/packages/contracts/src/lite.ts")).toBe(true);
    expect(isSharedRuntimeHelperModule("/repo/packages/i18n/src/translator.ts")).toBe(true);
    expect(isSharedRuntimeHelperModule("/repo/packages/plugin-kernel/src/index.ts")).toBe(true);
    expect(isSharedRuntimeHelperModule("/repo/packages/blog-core/src/index.ts")).toBe(true);
    expect(isSharedRuntimeHelperModule("/repo/packages/server/src/infra/errors.ts")).toBe(true);
    expect(isSharedRuntimeHelperModule("/app/node_modules/@openrin/core/features.js")).toBe(true);
    expect(isSharedRuntimeHelperModule("/app/node_modules/@openrin/server/infra/utils.js")).toBe(
      true,
    );

    expect(isSharedRuntimeHelperModule("/repo/packages/i18n/src/dictionaries/en/public.ts")).toBe(
      false,
    );
    expect(isSharedRuntimeHelperModule("/repo/packages/i18n/src/errors/zh-CN.ts")).toBe(false);
    expect(isSharedRuntimeHelperModule("/repo/packages/db/src/migrations.ts")).toBe(false);
    expect(isSharedRuntimeHelperModule("/repo/packages/db/src/migrations-manifest.ts")).toBe(false);
    expect(isSharedRuntimeHelperModule("/repo/packages/db/migrations/0001_init.sql")).toBe(false);
    expect(isSharedRuntimeHelperModule("/repo/packages/server/src/infra/ai-provider.ts")).toBe(
      false,
    );
    expect(isSharedRuntimeHelperModule("/repo/node_modules/marked/lib/marked.esm.js")).toBe(false);
    expect(isSharedRuntimeHelperModule("/repo/plugins/importer/src/server.ts")).toBe(false);
    expect(isSharedRuntimeHelperModule("/repo/packages/theme-classic/src/index.ts")).toBe(false);
  });
});

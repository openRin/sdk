import type { Plugin } from "vite";

const LEGACY_FONT_URL_RE =
  /,?\s*url\(\s*["']?[^)"']+\.(?:woff|ttf)(?:[?#][^)"']*)?["']?\s*\)(?:\s*format\([^)]*\))?/gi;

export async function withProductionNodeEnv<T>(fn: () => Promise<T>): Promise<T> {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevViteUserNodeEnv = process.env.VITE_USER_NODE_ENV;
  process.env.NODE_ENV = "production";
  delete process.env.VITE_USER_NODE_ENV;
  try {
    return await fn();
  } finally {
    if (prevNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = prevNodeEnv;
    }
    if (prevViteUserNodeEnv !== undefined) {
      process.env.VITE_USER_NODE_ENV = prevViteUserNodeEnv;
    }
  }
}

export function stripLegacyKatexFontUrls(css: string): string {
  return css
    .replace(LEGACY_FONT_URL_RE, "")
    .replace(/src:\s*,\s*/gi, "src:")
    .replace(/,\s*([;}])/g, "$1");
}

export function stripLegacyKatexFonts(): Plugin {
  return {
    name: "strip-legacy-katex-fonts",
    enforce: "pre",
    transform(code, id) {
      const cleanId = id.split("?", 1)[0] ?? id;
      if (!cleanId.includes("katex") || !cleanId.endsWith(".css")) {
        return null;
      }
      const next = stripLegacyKatexFontUrls(code);
      return next === code ? null : { code: next, map: null };
    },
  };
}

const MERMAID_CORE_CHUNK_RE = /mermaid\/dist\/chunks\/mermaid\.core\/chunk-[^/]+\.mjs$/;
const ELK_LAYOUT_LOADERS_RE =
  /var\s+elkLayoutLoaders\s*=\s*(?:\/\*\s*@__PURE__\s*\*\/\s*)?__name\(\(\)\s*=>\s*\{[\s\S]*?\},\s*["']elkLayoutLoaders["']\);/;

export function stripMermaidElkLayoutCode(code: string): string {
  return code.replace(ELK_LAYOUT_LOADERS_RE, "var elkLayoutLoaders = () => [];");
}

/**
 * Strips Mermaid's bundled ELK layout registration so the ~1.47 MiB raw elkjs
 * chunk is never emitted. `prose-mermaid.ts` enforces `layout: "dagre"`.
 */
export function stripMermaidElkLayout(): Plugin {
  return {
    name: "strip-mermaid-elk-layout",
    enforce: "pre",
    transform(code, id) {
      const cleanId = (id.split("?", 1)[0] ?? id).replace(/\\/g, "/");
      if (!MERMAID_CORE_CHUNK_RE.test(cleanId) || !code.includes("elkLayoutLoaders")) {
        return null;
      }
      const next = stripMermaidElkLayoutCode(code);
      return next === code ? null : { code: next, map: null };
    },
  };
}

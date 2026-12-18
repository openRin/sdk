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

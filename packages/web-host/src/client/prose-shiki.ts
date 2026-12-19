/// <reference types="vite/client" />
import type { HighlighterCore, LanguageRegistration } from "shiki/core";

export type LangLoader = () => Promise<{ default: LanguageRegistration[] }>;

export interface ShikiHighlighterLike {
  loadLanguage: (lang: LanguageRegistration[]) => Promise<void>;
  codeToHtml: (
    code: string,
    options: {
      lang: string;
      themes: { light: string; dark: string };
      defaultColor: false;
    },
  ) => string;
}

export interface ShikiEnhanceOptions {
  loadShiki?: () => Promise<ShikiHighlighterLike>;
  langLoaders?: Record<string, LangLoader>;
}

export const COMMON_LANG_LOADERS: Record<string, LangLoader> = {
  javascript: () => import("@shikijs/langs/javascript"),
  js: () => import("@shikijs/langs/javascript"),
  typescript: () => import("@shikijs/langs/typescript"),
  ts: () => import("@shikijs/langs/typescript"),
  jsx: () => import("@shikijs/langs/jsx"),
  tsx: () => import("@shikijs/langs/tsx"),
  vue: () => import("@shikijs/langs/vue"),
  astro: () => import("@shikijs/langs/astro"),
  html: () => import("@shikijs/langs/html"),
  css: () => import("@shikijs/langs/css"),
  json: () => import("@shikijs/langs/json"),
  yaml: () => import("@shikijs/langs/yaml"),
  yml: () => import("@shikijs/langs/yaml"),
  markdown: () => import("@shikijs/langs/markdown"),
  md: () => import("@shikijs/langs/markdown"),
  bash: () => import("@shikijs/langs/shellscript"),
  sh: () => import("@shikijs/langs/shellscript"),
  shell: () => import("@shikijs/langs/shellscript"),
  shellscript: () => import("@shikijs/langs/shellscript"),
  python: () => import("@shikijs/langs/python"),
  py: () => import("@shikijs/langs/python"),
  rust: () => import("@shikijs/langs/rust"),
  rs: () => import("@shikijs/langs/rust"),
  go: () => import("@shikijs/langs/go"),
  sql: () => import("@shikijs/langs/sql"),
  diff: () => import("@shikijs/langs/diff"),
  toml: () => import("@shikijs/langs/toml"),
  dockerfile: () => import("@shikijs/langs/dockerfile"),
  docker: () => import("@shikijs/langs/dockerfile"),
  xml: () => import("@shikijs/langs/xml"),
  c: () => import("@shikijs/langs/c"),
  cpp: () => import("@shikijs/langs/cpp"),
  "c++": () => import("@shikijs/langs/cpp"),
  csharp: () => import("@shikijs/langs/csharp"),
  cs: () => import("@shikijs/langs/csharp"),
  java: () => import("@shikijs/langs/java"),
  kotlin: () => import("@shikijs/langs/kotlin"),
  kt: () => import("@shikijs/langs/kotlin"),
  swift: () => import("@shikijs/langs/swift"),
  php: () => import("@shikijs/langs/php"),
  ruby: () => import("@shikijs/langs/ruby"),
  rb: () => import("@shikijs/langs/ruby"),
  lua: () => import("@shikijs/langs/lua"),
  nginx: () => import("@shikijs/langs/nginx"),
  ini: () => import("@shikijs/langs/ini"),
  powershell: () => import("@shikijs/langs/powershell"),
  ps1: () => import("@shikijs/langs/powershell"),
  graphql: () => import("@shikijs/langs/graphql"),
  gql: () => import("@shikijs/langs/graphql"),
  scss: () => import("@shikijs/langs/scss"),
  less: () => import("@shikijs/langs/less"),
  svelte: () => import("@shikijs/langs/svelte"),
  nix: () => import("@shikijs/langs/nix"),
  zig: () => import("@shikijs/langs/zig"),
  makefile: () => import("@shikijs/langs/makefile"),
  make: () => import("@shikijs/langs/makefile"),
  cmake: () => import("@shikijs/langs/cmake"),
  http: () => import("@shikijs/langs/http"),
  prisma: () => import("@shikijs/langs/prisma"),
  hcl: () => import("@shikijs/langs/hcl"),
  dart: () => import("@shikijs/langs/dart"),
  scala: () => import("@shikijs/langs/scala"),
  r: () => import("@shikijs/langs/r"),
  perl: () => import("@shikijs/langs/perl"),
  latex: () => import("@shikijs/langs/latex"),
  tex: () => import("@shikijs/langs/latex"),
  csv: () => import("@shikijs/langs/csv"),
};

const LANG_ALIASES: Record<string, string> = {
  js: "javascript",
  ts: "typescript",
  yml: "yaml",
  md: "markdown",
  bash: "shellscript",
  sh: "shellscript",
  shell: "shellscript",
  py: "python",
  rs: "rust",
  docker: "dockerfile",
  "c++": "cpp",
  cs: "csharp",
  kt: "kotlin",
  rb: "ruby",
  ps1: "powershell",
  gql: "graphql",
  make: "makefile",
  tex: "latex",
};

function resolveCanonicalLang(lang: string): string {
  return LANG_ALIASES[lang] ?? lang;
}

let shikiPromise: Promise<HighlighterCore> | null = null;
const loadedLangs = new Set<string>();
const inFlightLangLoads = new Map<string, Promise<LanguageRegistration[] | null>>();

function fetchLangRegistration(
  canonicalLang: string,
  loader: LangLoader,
  useCustomRuntime: boolean,
): Promise<LanguageRegistration[] | null> {
  if (!useCustomRuntime) {
    const existing = inFlightLangLoads.get(canonicalLang);
    if (existing) return existing;
  }
  const promise = loader()
    .then((mod) => mod.default)
    .catch(() => null)
    .finally(() => {
      if (!useCustomRuntime) {
        inFlightLangLoads.delete(canonicalLang);
      }
    });
  if (!useCustomRuntime) {
    inFlightLangLoads.set(canonicalLang, promise);
  }
  return promise;
}

function loadShiki(): Promise<HighlighterCore> {
  if (!shikiPromise) {
    shikiPromise = (async () => {
      const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, lightTheme, darkTheme] =
        await Promise.all([
          import("shiki/core"),
          import("shiki/engine/javascript"),
          import("@shikijs/themes/github-light"),
          import("@shikijs/themes/github-dark"),
        ]);
      return createHighlighterCore({
        themes: [lightTheme.default, darkTheme.default],
        langs: [],
        engine: createJavaScriptRegexEngine(),
      });
    })().catch((err) => {
      shikiPromise = null;
      throw err;
    });
  }
  return shikiPromise;
}

export async function enhanceCodeBlocks(
  pres: readonly HTMLElement[],
  options?: ShikiEnhanceOptions,
): Promise<void> {
  const langLoaders = options?.langLoaders ?? COMMON_LANG_LOADERS;
  const targets: Array<{ pre: HTMLElement; lang: string; canonicalLang: string }> = [];
  for (const pre of pres) {
    if (pre.classList.contains("shiki")) continue;
    const lang = (pre.dataset.language || "").trim().toLowerCase();
    if (!lang || lang === "mermaid" || !langLoaders[lang]) continue;
    const canonicalLang = resolveCanonicalLang(lang);
    targets.push({ pre, lang, canonicalLang });
  }
  if (targets.length === 0) return;

  const useCustomRuntime = Boolean(options?.loadShiki || options?.langLoaders);
  const readyLangs = useCustomRuntime ? new Set<string>() : loadedLangs;
  const distinctCanonical = [...new Set(targets.map((t) => t.canonicalLang))];
  const missingLangs = distinctCanonical.filter((canonical) => !readyLangs.has(canonical));

  // Start Shiki core + themes and all needed language imports concurrently in one Promise.all
  const [highlighter, ...fetchedLangs] = await Promise.all([
    options?.loadShiki ? options.loadShiki() : loadShiki(),
    ...missingLangs.map(async (canonical) => {
      const loader =
        langLoaders[canonical] ??
        langLoaders[targets.find((t) => t.canonicalLang === canonical)?.lang ?? ""];
      if (!loader) return null;
      const registration = await fetchLangRegistration(canonical, loader, useCustomRuntime);
      return registration ? { lang: canonical, registration } : null;
    }),
  ]);

  const toRegister = fetchedLangs.filter(
    (item): item is { lang: string; registration: LanguageRegistration[] } =>
      item !== null && !readyLangs.has(item.lang),
  );
  if (toRegister.length > 0) {
    await Promise.allSettled(
      toRegister.map(async ({ lang, registration }) => {
        await highlighter.loadLanguage(registration);
        readyLangs.add(lang);
      }),
    );
  }

  for (const { pre, lang, canonicalLang } of targets) {
    if (
      pre.isConnected === false ||
      !readyLangs.has(canonicalLang) ||
      pre.classList.contains("shiki")
    ) {
      continue;
    }
    const code = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
    const html = highlighter.codeToHtml(code, {
      lang,
      themes: { light: "github-light", dark: "github-dark" },
      defaultColor: false,
    });
    const tpl = document.createElement("template");
    tpl.innerHTML = html.trim();
    const nextPre = tpl.content.firstElementChild;
    if (!(nextPre instanceof HTMLElement)) continue;
    nextPre.dataset.language = lang;
    nextPre.dataset.rinEnhanced = "1";
    pre.replaceWith(nextPre);
  }
}

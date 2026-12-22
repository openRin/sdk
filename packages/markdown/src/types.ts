import type { EntryFeatures, RenderMode, TocItem } from "@openrin/contracts";
import type { ProseEmbedRef } from "./render/embeds.ts";

export type { ProseEmbedRef };

/**
 * Minimum compatible/safe cached HTML render schema version.
 *
 * ONLY increment when an existing cached entry must be re-rendered:
 * - security/XSS sanitizer tightening that needs historical HTML re-sanitized
 * - breaking DOM/structure changes to existing Markdown elements
 *
 * NEVER increment for purely additive new syntax (e.g. `[[type:key]]` embeds
 * or ` ```html live ` blocks) that historical articles cannot contain.
 *
 * History:
 * - v1: Initial Markdown HTML render
 * - v2: Callout cards and syntax highlighting
 * - v3: Self-closing callout SVG fix and main-aligned callout markup
 * - v4: #616 rich HTML/CSS/SVG + optional <style> sanitizer upgrade
 * - v5: GFM footnotes support (additive `[[type:key]]` & `html live` stay on v5)
 */
export const RENDER_VERSION = 5;

export interface CompiledMarkdownResult {
  renderedHtml: string;
  plainText: string;
  toc: TocItem[];
  features: EntryFeatures;
  embeds?: ProseEmbedRef[];
  renderVersion: number;
  renderMode: RenderMode;
}

export interface SanitizeHtmlOptions {
  /**
   * Preserve sanitized `<style>` blocks (trusted author/admin articles only).
   * Defaults to `false` so untrusted user input (e.g. comments) stays strictly locked down.
   */
  allowStyleBlocks?: boolean;
  /**
   * Allow interactive ` ```html live ` sandboxed embed placeholders (`data-rin-live*`).
   * Defaults to `Boolean(allowStyleBlocks)` so trusted author prose gets live blocks
   * while untrusted user input (e.g. comments) stays strictly locked down.
   */
  allowLiveBlocks?: boolean;
}

/** Options for build-time / SSG / custom hook Markdown integration (e.g., Shiki, KaTeX, Mermaid). */
export interface HookedMarkdownOptions extends SanitizeHtmlOptions {
  /** Hook for Shiki/highlighter integration */
  highlightCode?: (code: string, lang: string) => Promise<string> | string;
  /** Hook for KaTeX math pre-rendering */
  renderMath?: (expression: string, displayMode: boolean) => Promise<string> | string;
  /** Hook for Mermaid SVG pre-rendering */
  renderMermaid?: (diagram: string) => Promise<string> | string;
}

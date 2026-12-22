import type { EntryFeatures, RenderMode, TocItem } from "@openrin/contracts";
import type { ProseEmbedRef } from "./render/embeds.ts";

export type { ProseEmbedRef };

/**
 * Monotonically incremented whenever the Markdown HTML output or sanitization
 * semantics change in a way that benefits from re-rendering cached entries:
 * - v1: Initial Markdown HTML render
 * - v2: Callout cards and syntax highlighting
 * - v3: Self-closing callout SVG fix and main-aligned callout markup
 * - v4: #616 rich HTML/CSS/SVG + optional <style> sanitizer upgrade
 * - v5: GFM footnotes support
 * - v6: Interactive `html live` sandboxed embeds
 */
export const RENDER_VERSION = 6;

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

/** @jsxImportSource @openrin/jsx */
import { raw, renderNode, type SsrNode } from "./jsx-runtime.ts";

export { raw };

export function cx(...inputs: Array<string | false | null | undefined>): string {
  let out = "";
  for (let i = 0; i < inputs.length; i++) {
    const part = inputs[i];
    if (part) {
      out = out ? `${out} ${part}` : part;
    }
  }
  return out;
}

/** Only pass trusted markup or editor HTML already processed by sanitizeRenderedHtml. */
export function RawHtml({ html }: { html: string }) {
  return raw(html);
}

/** Use trusted script source. Serialize dynamic data with escapeJsonForHtml. */
export function InlineScript({ code }: { code: string }) {
  return <script data-cfasync="false">{raw(code)}</script>;
}

/** Only pass trusted theme CSS. */
export function InlineStyle({ css }: { css: string }) {
  return <style>{raw(css)}</style>;
}

export function escapeJsonForHtml(value: unknown): string {
  return (JSON.stringify(value) ?? "null")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

export function renderHtmlDocument(node: SsrNode): string {
  const markup = renderNode(node);
  return /^<!doctype\b/i.test(markup) ? markup : `<!doctype html>\n${markup}`;
}

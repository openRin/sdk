export type SsrNode = SafeHtml | string | number | boolean | null | undefined | SsrNode[];

export class SafeHtml {
  constructor(public readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

export function raw(html: string): SafeHtml {
  return new SafeHtml(html);
}

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

export function escapeHtml(str: string): string {
  let out = "";
  let lastIndex = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code > 62 || code < 34) continue;
    let escaped: string | undefined;
    switch (code) {
      case 38:
        escaped = "&amp;";
        break;
      case 60:
        escaped = "&lt;";
        break;
      case 62:
        escaped = "&gt;";
        break;
      case 34:
        escaped = "&quot;";
        break;
      case 39:
        escaped = "&#39;";
        break;
    }
    if (escaped !== undefined) {
      out += str.slice(lastIndex, i) + escaped;
      lastIndex = i + 1;
    }
  }
  return lastIndex === 0 ? str : out + str.slice(lastIndex);
}

function formatStyle(style: unknown): string {
  if (typeof style === "string") return style;
  if (typeof style !== "object" || style === null) return "";
  const obj = style as Record<string, unknown>;
  const parts: string[] = [];
  for (const k in obj) {
    if (!Object.hasOwn(obj, k)) continue;
    const v = obj[k];
    if (v === undefined || v === null || v === false) continue;
    const prop = k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
    parts.push(`${prop}:${v}`);
  }
  return parts.join(";");
}

function renderAttrs(props: Record<string, unknown>): string {
  let out = "";
  for (const rawKey in props) {
    if (!Object.hasOwn(props, rawKey)) continue;
    const val = props[rawKey];
    if (
      rawKey === "children" ||
      rawKey === "key" ||
      val === undefined ||
      val === null ||
      val === false
    ) {
      continue;
    }
    const key = rawKey === "className" ? "class" : rawKey === "htmlFor" ? "for" : rawKey;
    if (val === true) {
      out += key.startsWith("aria-") ? ` ${key}="true"` : ` ${key}`;
      continue;
    }
    if (key === "style") {
      const str = formatStyle(val);
      if (!str) continue;
      out += ` style="${escapeHtml(str)}"`;
      continue;
    }
    if (typeof val === "number") {
      out += ` ${key}="${val}"`;
      continue;
    }
    out += ` ${key}="${escapeHtml(String(val))}"`;
  }
  return out;
}

export function renderNode(node: SsrNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (node instanceof SafeHtml) return node.value;
  if (Array.isArray(node)) {
    let out = "";
    for (let i = 0; i < node.length; i++) {
      out += renderNode(node[i]);
    }
    return out;
  }
  if (typeof node === "number") return String(node);
  return escapeHtml(String(node));
}

export function Fragment(props: { children?: SsrNode }): SafeHtml {
  return new SafeHtml(renderNode(props.children));
}

export type ComponentFn<P = Record<string, unknown>> = (props: P) => SsrNode;

export function jsx<P extends Record<string, unknown>>(
  tag: string | ComponentFn<P>,
  props: P | null,
): SsrNode {
  const p = (props ?? {}) as Record<string, unknown>;
  if (typeof tag === "function") {
    return tag(p as P);
  }
  const attrs = renderAttrs(p);
  if (VOID_TAGS.has(tag)) {
    return new SafeHtml(`<${tag}${attrs}/>`);
  }
  const inner = renderNode(p.children as SsrNode);
  return new SafeHtml(`<${tag}${attrs}>${inner}</${tag}>`);
}

export const jsxs = jsx;

export namespace JSX {
  export type Element = SsrNode;
  export interface IntrinsicAttributes {
    key?: string | number;
  }
  export interface ElementChildrenAttribute {
    children: Record<never, never>;
  }
  export interface IntrinsicElements {
    [elemName: string]: Record<string, unknown>;
  }
}

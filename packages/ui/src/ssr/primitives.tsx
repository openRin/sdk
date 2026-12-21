/** @jsxImportSource @openrin/jsx */
import {
  type ImageDisplaySize,
  type MediaVariantDTO,
  resolveImageSource,
} from "@openrin/contracts/lite";
import { cx, type SsrNode } from "@openrin/jsx";
import { escapeHtml, jsx, raw, renderNode } from "@openrin/jsx/jsx-runtime";

export type SpaceToken =
  0 | 1 | 2 | 3 | 4 | 5 | 6 | 8 | "0" | "1" | "2" | "3" | "4" | "5" | "6" | "8";
export type AlignToken = "start" | "center" | "end" | "stretch" | "baseline";
export type JustifyToken = "start" | "center" | "end" | "between";
export type SurfaceVariant = "bordered" | "elevated" | "flat";
export type PaddingToken = "none" | "sm" | "md" | "lg";
export type TextTone = "default" | "muted" | "accent" | "danger" | "success";
export type TextSize = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";
export type TextWeight = "normal" | "medium" | "semibold" | "bold";
export type BadgeTone = "default" | "accent" | "muted" | "success" | "warning" | "danger";
export type BadgeVariant = "badge" | "dot" | "counter";

export interface BasePrimitiveProps {
  as?: string;
  id?: string;
  class?: string;
  role?: string;
  title?: string;
  style?: string;
  "aria-label"?: string;
  "aria-hidden"?: boolean | "true" | "false";
  "aria-current"?: string;
  children?: SsrNode;
  [dataAttr: `data-${string}`]: string | number | boolean | undefined;
}

function appendBaseAttrs(
  props: BasePrimitiveProps,
  baseClass: string,
  skipAriaHidden = false,
): string {
  let attrs = props.class
    ? ` class="${baseClass} ${escapeHtml(props.class)}"`
    : ` class="${baseClass}"`;
  if (props.id !== undefined) attrs += ` id="${escapeHtml(props.id)}"`;
  if (props.role !== undefined) attrs += ` role="${escapeHtml(props.role)}"`;
  if (props.title !== undefined) attrs += ` title="${escapeHtml(props.title)}"`;
  if (props.style !== undefined) attrs += ` style="${escapeHtml(props.style)}"`;
  if (props["aria-label"] !== undefined) {
    attrs += ` aria-label="${escapeHtml(props["aria-label"])}"`;
  }
  if (!skipAriaHidden && props["aria-hidden"] !== undefined && props["aria-hidden"] !== false) {
    attrs += ` aria-hidden="${props["aria-hidden"] === true ? "true" : escapeHtml(props["aria-hidden"])}"`;
  }
  if (props["aria-current"] !== undefined) {
    attrs += ` aria-current="${escapeHtml(props["aria-current"])}"`;
  }
  const rawProps = props as Record<string, unknown>;
  for (const key in rawProps) {
    if (!Object.hasOwn(rawProps, key)) continue;
    if (key.charCodeAt(0) === 100 && key.startsWith("data-")) {
      const val = rawProps[key];
      if (val !== undefined && val !== false) {
        attrs += val === true ? ` ${key}=""` : ` ${key}="${escapeHtml(String(val))}"`;
      }
    }
  }
  return attrs;
}

export interface RowProps extends BasePrimitiveProps {
  gap?: SpaceToken;
  align?: AlignToken;
  justify?: JustifyToken;
  wrap?: boolean;
  inline?: boolean;
}

export function Row(props: RowProps) {
  const tag = props.as ?? "div";
  let attrs = appendBaseAttrs(props, "rin-row");
  attrs += ` data-gap="${props.gap ?? 2}"`;
  if (props.align !== undefined) attrs += ` data-align="${props.align}"`;
  if (props.justify !== undefined) attrs += ` data-justify="${props.justify}"`;
  if (props.wrap) attrs += ' data-wrap="true"';
  if (props.inline) attrs += ' data-inline="true"';
  return raw(`<${tag}${attrs}>${renderNode(props.children)}</${tag}>`);
}

export interface ColumnProps extends BasePrimitiveProps {
  gap?: SpaceToken;
  align?: AlignToken;
  justify?: JustifyToken;
}

export function Column(props: ColumnProps) {
  const tag = props.as ?? "div";
  let attrs = appendBaseAttrs(props, "rin-column");
  attrs += ` data-gap="${props.gap ?? 3}"`;
  if (props.align !== undefined) attrs += ` data-align="${props.align}"`;
  if (props.justify !== undefined) attrs += ` data-justify="${props.justify}"`;
  return raw(`<${tag}${attrs}>${renderNode(props.children)}</${tag}>`);
}

export interface GridProps extends BasePrimitiveProps {
  cols?: 1 | 2 | 3 | 4 | "auto";
  gap?: SpaceToken;
}

export function Grid(props: GridProps) {
  const tag = props.as ?? "div";
  const attrs = `${appendBaseAttrs(props, "rin-grid")} data-cols="${props.cols ?? 2}" data-gap="${props.gap ?? 4}"`;
  return raw(`<${tag}${attrs}>${renderNode(props.children)}</${tag}>`);
}

export interface MasonryProps extends BasePrimitiveProps {
  cols?: 1 | 2 | 3;
}

export function Masonry(props: MasonryProps) {
  const tag = props.as ?? "div";
  const attrs = `${appendBaseAttrs(props, "rin-masonry")} data-cols="${props.cols ?? 2}"`;
  return raw(`<${tag}${attrs}>${renderNode(props.children)}</${tag}>`);
}

export interface ContainerProps extends BasePrimitiveProps {
  size?: "sm" | "md" | "lg" | "xl" | "full";
}

export function Container(props: ContainerProps) {
  const tag = props.as ?? "div";
  const attrs = `${appendBaseAttrs(props, "rin-container")} data-size="${props.size ?? "lg"}"`;
  return raw(`<${tag}${attrs}>${renderNode(props.children)}</${tag}>`);
}

export interface SurfaceProps extends BasePrimitiveProps {
  variant?: SurfaceVariant;
  padding?: PaddingToken;
  interactive?: boolean;
}

export function Surface(props: SurfaceProps) {
  const tag = props.as ?? "div";
  let attrs = `${appendBaseAttrs(props, "rin-surface")} data-variant="${props.variant ?? "bordered"}" data-padding="${props.padding ?? "md"}"`;
  if (props.interactive) attrs += ' data-interactive="true"';
  return raw(`<${tag}${attrs}>${renderNode(props.children)}</${tag}>`);
}

export interface TextProps extends BasePrimitiveProps {
  tone?: TextTone;
  size?: TextSize;
  weight?: TextWeight;
  truncate?: boolean;
  clamp?: 2;
}

export function Text(props: TextProps) {
  const tag = props.as ?? "span";
  let attrs = `${appendBaseAttrs(props, "rin-text")} data-tone="${props.tone ?? "default"}" data-size="${props.size ?? "sm"}"`;
  if (props.weight !== undefined) attrs += ` data-weight="${props.weight}"`;
  if (props.truncate) attrs += ' data-truncate="true"';
  if (props.clamp) attrs += ` data-clamp="${props.clamp}"`;
  return raw(`<${tag}${attrs}>${renderNode(props.children)}</${tag}>`);
}

export interface ImageProps extends BasePrimitiveProps {
  src: string;
  alt?: string;
  size?: ImageDisplaySize;
  sizes?: string;
  variants?: readonly MediaVariantDTO[];
  blurhash?: string | null;
  blurhashMode?: "inline" | "cover";
  loading?: "lazy" | "eager";
  decoding?: "async" | "sync" | "auto";
  referrerpolicy?: string;
}

export function RinImage({
  src,
  alt = "",
  size = "md",
  sizes,
  variants,
  blurhash,
  blurhashMode,
  loading = "lazy",
  decoding = "async",
  class: className,
  ...rest
}: ImageProps) {
  const resolved = resolveImageSource(src, { size, variants });
  const trimmedBlurhash = typeof blurhash === "string" ? blurhash.trim() : "";
  return jsx("img", {
    ...rest,
    class: className,
    src: resolved.src,
    ...(resolved.srcset ? { srcset: resolved.srcset } : {}),
    ...(resolved.srcset && sizes ? { sizes } : {}),
    alt,
    loading,
    decoding,
    ...(resolved.originalSrc && resolved.originalSrc !== resolved.src
      ? { "data-rin-original-src": resolved.originalSrc }
      : {}),
    ...(trimmedBlurhash ? { "data-rin-blurhash": trimmedBlurhash } : {}),
    ...(blurhashMode === "cover" ? { "data-rin-blurhash-mode": "cover" } : {}),
  });
}

export const Image = RinImage;

export interface AvatarProps extends BasePrimitiveProps {
  src?: string | null;
  alt?: string;
  name?: string;
  size?: "sm" | "md" | "lg";
}

export function Avatar(props: AvatarProps) {
  const tag = props.as ?? "span";
  const hasSrc = Boolean(props.src);
  let attrs = `${appendBaseAttrs(props, "rin-avatar", !hasSrc)} data-size="${props.size ?? "sm"}"`;
  if (!hasSrc) attrs += ' aria-hidden="true"';
  const inner = hasSrc
    ? renderNode(<RinImage src={props.src!} alt={props.alt ?? props.name ?? ""} size="xs" />)
    : escapeHtml((props.name?.trim().slice(0, 1) || "?").toUpperCase());
  return raw(`<${tag}${attrs}>${inner}</${tag}>`);
}

export interface BadgeProps extends BasePrimitiveProps {
  tone?: BadgeTone;
  variant?: BadgeVariant;
  dot?: boolean;
}

export function Badge(props: BadgeProps) {
  const tag = props.as ?? "span";
  let attrs = `${appendBaseAttrs(props, "rin-badge")} data-tone="${props.tone ?? "default"}"`;
  if (props.variant && props.variant !== "badge") {
    attrs += ` data-variant="${props.variant}"`;
  }
  if (props.dot !== undefined) {
    attrs += ` data-dot="${props.dot ? "true" : "false"}"`;
  }
  return raw(`<${tag}${attrs}>${renderNode(props.children)}</${tag}>`);
}

export function Spacer({ class: className }: { class?: string }) {
  return <span class={cx("rin-spacer", className)} aria-hidden="true" />;
}

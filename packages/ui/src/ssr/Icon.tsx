/** @jsxImportSource @openrin/jsx */
import type { SafeHtml } from "@openrin/jsx";
import { jsx, raw, renderNode } from "@openrin/jsx/jsx-runtime";
import type { IconNode } from "lucide";

export type { IconNode };

const iconInnerCache = new WeakMap<IconNode, SafeHtml>();

function getIconInner(icon: IconNode): SafeHtml {
  let cached = iconInnerCache.get(icon);
  if (!cached) {
    let html = "";
    for (let i = 0; i < icon.length; i++) {
      const [tag, attrs] = icon[i]!;
      html += renderNode(jsx(tag, attrs));
    }
    cached = raw(html);
    iconInnerCache.set(icon, cached);
  }
  return cached;
}

export interface IconProps {
  icon: IconNode;
  size?: number;
  strokeWidth?: number;
  class?: string;
  "aria-label"?: string;
}

export function Icon({
  icon,
  size = 16,
  strokeWidth = 2,
  class: className,
  "aria-label": ariaLabel,
}: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={strokeWidth}
      stroke-linecap="round"
      stroke-linejoin="round"
      class={className}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : "true"}
    >
      {getIconInner(icon)}
    </svg>
  );
}

import {
  type BuiltinNavItemDTO,
  classifyNavIcon,
  isSafeNavHref,
  MAX_NAV_ICON_LENGTH,
  normalizeNavPath,
  type SiteNavItemConfig,
  type SupportedLocale,
} from "@openrin/contracts";
import { sanitizeSvg } from "@openrin/markdown/edge";
import { AppError } from "../infra/errors.ts";

export function hashBuiltinNavSignature(items: readonly BuiltinNavItemDTO[]): string {
  if (items.length === 0) return "none";
  const input = JSON.stringify(items);
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function isSingleSvgDocument(svg: string): boolean {
  const lower = svg.toLowerCase();
  const isSingleClosedSvg =
    lower.endsWith("</svg>") && lower.indexOf("</svg>") === lower.length - 6;
  const isSelfClosingSvg = lower.endsWith("/>") && lower.indexOf("<", 1) === -1;
  return /^<svg(?:\s|>|\/)/i.test(svg) && (isSingleClosedSvg || isSelfClosingSvg);
}

async function sanitizeNavIcon(
  rawIcon: string | undefined,
  index: number,
  field: "icon" | "activeIcon" = "icon",
): Promise<string | undefined> {
  const trimmed = rawIcon?.trim() ?? "";
  if (!trimmed) {
    return undefined;
  }
  const classified = classifyNavIcon(trimmed);
  if (!classified) {
    throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
      details: [
        {
          path: [{ key: "navigation" }, { key: index }, { key: field }],
          message: "Invalid navigation icon: expected inline <svg> or safe image URL",
        },
      ],
    });
  }
  if (classified.kind === "url") {
    return classified.url;
  }
  const sanitized = isSingleSvgDocument(classified.svg) ? sanitizeSvg(classified.svg).trim() : "";
  if (!isSingleSvgDocument(sanitized) || sanitized.length > MAX_NAV_ICON_LENGTH) {
    throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
      details: [
        {
          path: [{ key: "navigation" }, { key: index }, { key: field }],
          message: "Invalid SVG navigation icon after sanitization",
        },
      ],
    });
  }
  return sanitized;
}

export async function normalizeNavigationConfig(
  items: readonly SiteNavItemConfig[],
): Promise<SiteNavItemConfig[]> {
  if (items.length > 50) {
    throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
  }
  const normalized: SiteNavItemConfig[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const id = item.id.trim();
    if (!id) {
      throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
    }

    const cleanedLabels: Partial<Record<SupportedLocale, string>> = {};
    if (item.labels) {
      for (const [loc, value] of Object.entries(item.labels)) {
        if (typeof value !== "string") continue;
        const trimmed = value.trim();
        if (trimmed) {
          cleanedLabels[loc as SupportedLocale] = trimmed;
        }
      }
    }
    const hasLabels = Object.keys(cleanedLabels).length > 0;
    const label = item.label?.trim() || undefined;
    const icon = await sanitizeNavIcon(item.icon, i, "icon");
    const activeIcon = icon ? await sanitizeNavIcon(item.activeIcon, i, "activeIcon") : undefined;
    const iconOnly = Boolean(icon && item.iconOnly);
    const tooltip = item.tooltip?.trim() || undefined;
    const presentation = {
      ...(icon ? { icon } : {}),
      ...(activeIcon ? { activeIcon } : {}),
      ...(iconOnly ? { iconOnly: true } : {}),
      ...(tooltip ? { tooltip } : {}),
    };

    if (item.kind === "builtin") {
      const rawTarget = (item.target ?? id).trim();
      if (!rawTarget) {
        throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
      }
      const target = rawTarget.startsWith("/") ? normalizeNavPath(rawTarget) : rawTarget;
      normalized.push({
        id,
        kind: "builtin",
        target,
        ...(label ? { label } : {}),
        ...(hasLabels ? { labels: cleanedLabels } : {}),
        visible: Boolean(item.visible),
        ...(item.external !== undefined ? { external: Boolean(item.external) } : {}),
        ...presentation,
      });
      continue;
    }

    const rawHref = item.href?.trim() ?? "";
    if (!rawHref || !isSafeNavHref(rawHref)) {
      throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
        details: [
          {
            path: [{ key: "navigation" }, { key: i }, { key: "href" }],
            message: "Unsafe or empty navigation URL",
          },
        ],
      });
    }
    if (!label && !hasLabels) {
      throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
        details: [
          {
            path: [{ key: "navigation" }, { key: i }, { key: "label" }],
            message: "Custom navigation item requires a label",
          },
        ],
      });
    }

    let normalizedHref = rawHref;
    if (rawHref.startsWith("/")) {
      const suffixIdx = rawHref.search(/[?#]/);
      const pathPart = suffixIdx === -1 ? rawHref : rawHref.slice(0, suffixIdx);
      const suffix = suffixIdx === -1 ? "" : rawHref.slice(suffixIdx);
      normalizedHref = `${normalizeNavPath(pathPart)}${suffix}`;
    }

    normalized.push({
      id,
      kind: "custom",
      href: normalizedHref,
      ...(label ? { label } : {}),
      ...(hasLabels ? { labels: cleanedLabels } : {}),
      visible: Boolean(item.visible),
      ...(item.external !== undefined ? { external: Boolean(item.external) } : {}),
      ...presentation,
    });
  }
  return normalized;
}

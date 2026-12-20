import {
  type BuiltinNavItemDTO,
  classifyNavIcon,
  isSafeNavHref,
  MAX_NAV_GROUP_CHILDREN,
  MAX_NAV_ICON_LENGTH,
  NAV_FOLD_DIVIDER_ID,
  normalizeNavPath,
  type SiteNavItemConfig,
  type SiteNavLeafItemConfig,
  type SupportedLocale,
} from "@openrin/contracts";
import { sanitizeSvg } from "@openrin/markdown/edge";
import { AppError } from "../infra/errors.ts";

const MAX_TOTAL_NAV_ITEMS = 50;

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
  path: Array<{ key: string | number }>,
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
          path: [...path, { key: field }],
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
          path: [...path, { key: field }],
          message: "Invalid SVG navigation icon after sanitization",
        },
      ],
    });
  }
  return sanitized;
}

function cleanNavLabels(raw?: Partial<Record<SupportedLocale, string>>): {
  labels: Partial<Record<SupportedLocale, string>>;
  hasLabels: boolean;
} {
  const labels: Partial<Record<SupportedLocale, string>> = {};
  if (raw) {
    for (const [loc, value] of Object.entries(raw)) {
      if (typeof value !== "string") continue;
      const trimmed = value.trim();
      if (trimmed) {
        labels[loc as SupportedLocale] = trimmed;
      }
    }
  }
  return { labels, hasLabels: Object.keys(labels).length > 0 };
}

async function normalizeNavPresentation(
  item: SiteNavItemConfig,
  path: Array<{ key: string | number }>,
) {
  const icon = await sanitizeNavIcon(item.icon, path, "icon");
  const activeIcon = icon ? await sanitizeNavIcon(item.activeIcon, path, "activeIcon") : undefined;
  const iconOnly = Boolean(icon && item.iconOnly);
  const tooltip = item.tooltip?.trim() || undefined;
  return {
    ...(icon ? { icon } : {}),
    ...(activeIcon ? { activeIcon } : {}),
    ...(iconOnly ? { iconOnly: true } : {}),
    ...(tooltip ? { tooltip } : {}),
  };
}

async function normalizeLeafNavItem(
  item: SiteNavItemConfig | SiteNavLeafItemConfig,
  index: number,
  parentIndex?: number,
): Promise<SiteNavLeafItemConfig> {
  const path: Array<{ key: string | number }> =
    parentIndex === undefined
      ? [{ key: "navigation" }, { key: index }]
      : [{ key: "navigation" }, { key: parentIndex }, { key: "children" }, { key: index }];

  if (item.kind !== "builtin" && item.kind !== "custom") {
    throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
      details: [
        {
          path: [...path, { key: "kind" }],
          message: "Nested navigation items must be builtin or custom links",
        },
      ],
    });
  }

  const id = item.id.trim();
  if (!id) {
    throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
  }

  const { labels: cleanedLabels, hasLabels } = cleanNavLabels(item.labels);
  const label = item.label?.trim() || undefined;
  const presentation = await normalizeNavPresentation(item, path);

  if (item.kind === "builtin") {
    const rawTarget = (item.target ?? id).trim();
    if (!rawTarget) {
      throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
    }
    const target = rawTarget.startsWith("/") ? normalizeNavPath(rawTarget) : rawTarget;
    return {
      id,
      kind: "builtin",
      target,
      ...(label ? { label } : {}),
      ...(hasLabels ? { labels: cleanedLabels } : {}),
      visible: Boolean(item.visible),
      ...(item.external !== undefined ? { external: Boolean(item.external) } : {}),
      ...presentation,
    };
  }

  const rawHref = item.href?.trim() ?? "";
  if (!rawHref || !isSafeNavHref(rawHref)) {
    throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
      details: [
        {
          path: [...path, { key: "href" }],
          message: "Unsafe or empty navigation URL",
        },
      ],
    });
  }
  if (!label && !hasLabels) {
    throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
      details: [
        {
          path: [...path, { key: "label" }],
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

  return {
    id,
    kind: "custom",
    href: normalizedHref,
    ...(label ? { label } : {}),
    ...(hasLabels ? { labels: cleanedLabels } : {}),
    visible: Boolean(item.visible),
    ...(item.external !== undefined ? { external: Boolean(item.external) } : {}),
    ...presentation,
  };
}

export async function normalizeNavigationConfig(
  items: readonly SiteNavItemConfig[],
): Promise<SiteNavItemConfig[]> {
  if (items.length > MAX_TOTAL_NAV_ITEMS) {
    throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
  }
  const normalized: SiteNavItemConfig[] = [];
  let hasDivider = false;
  let totalCount = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    totalCount += 1;
    if (totalCount > MAX_TOTAL_NAV_ITEMS) {
      throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
        details: [
          {
            path: [{ key: "navigation" }, { key: i }],
            message: `Total navigation items must not exceed ${MAX_TOTAL_NAV_ITEMS}`,
          },
        ],
      });
    }

    if (item.kind === "divider") {
      if (hasDivider) continue;
      hasDivider = true;
      normalized.push({
        id: NAV_FOLD_DIVIDER_ID,
        kind: "divider",
        visible: Boolean(item.visible),
      });
      continue;
    }

    if (item.kind === "group") {
      const id = item.id.trim();
      if (!id) {
        throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
      }
      const path: Array<{ key: string | number }> = [{ key: "navigation" }, { key: i }];
      const { labels: cleanedLabels, hasLabels } = cleanNavLabels(item.labels);
      const label = item.label?.trim() || undefined;
      if (!label && !hasLabels) {
        throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
          details: [
            {
              path: [...path, { key: "label" }],
              message: "Navigation group requires a label",
            },
          ],
        });
      }
      const rawChildren = item.children ?? [];
      if (rawChildren.length > MAX_NAV_GROUP_CHILDREN) {
        throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
          details: [
            {
              path: [...path, { key: "children" }],
              message: `Navigation group must not exceed ${MAX_NAV_GROUP_CHILDREN} items`,
            },
          ],
        });
      }
      totalCount += rawChildren.length;
      if (totalCount > MAX_TOTAL_NAV_ITEMS) {
        throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
          details: [
            {
              path: [...path, { key: "children" }],
              message: `Total navigation items must not exceed ${MAX_TOTAL_NAV_ITEMS}`,
            },
          ],
        });
      }
      const presentation = await normalizeNavPresentation(item, path);
      const children: SiteNavLeafItemConfig[] = [];
      for (let j = 0; j < rawChildren.length; j++) {
        children.push(await normalizeLeafNavItem(rawChildren[j]!, j, i));
      }
      normalized.push({
        id,
        kind: "group",
        ...(label ? { label } : {}),
        ...(hasLabels ? { labels: cleanedLabels } : {}),
        visible: Boolean(item.visible),
        ...presentation,
        children,
      });
      continue;
    }

    normalized.push(await normalizeLeafNavItem(item, i));
  }
  return normalized;
}

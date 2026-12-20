import {
  type AdminMenuItemConfig,
  type AdminMenuLeafItemConfig,
  LOCKED_ADMIN_MENU_ITEM_IDS,
  MAX_ADMIN_MENU_GROUP_CHILDREN,
  MAX_ADMIN_MENU_ITEMS,
  type SupportedLocale,
} from "@openrin/contracts";
import { AppError } from "../infra/errors.ts";

const LOCKED_SET: ReadonlySet<string> = new Set(LOCKED_ADMIN_MENU_ITEM_IDS);

export function hashAdminMenuSignature(rawJson: string | undefined): string {
  if (!rawJson) return "none";
  let hash = 0x811c9dc5;
  for (let i = 0; i < rawJson.length; i++) {
    hash ^= rawJson.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function cleanLocaleLabels(
  raw: Partial<Record<SupportedLocale, string>> | undefined,
): Partial<Record<SupportedLocale, string>> | undefined {
  if (!raw) return undefined;
  const out: Partial<Record<SupportedLocale, string>> = {};
  let count = 0;
  for (const [locale, value] of Object.entries(raw)) {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (trimmed) {
      out[locale as SupportedLocale] = trimmed;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

export function normalizeAdminMenuConfig(
  raw: readonly AdminMenuItemConfig[],
): AdminMenuItemConfig[] {
  const seenLeafIds = new Set<string>();
  const seenGroupIds = new Set<string>();
  const normalized: AdminMenuItemConfig[] = [];
  let totalCount = 0;

  const pushCount = (path: Array<{ key: string | number }>) => {
    totalCount += 1;
    if (totalCount > MAX_ADMIN_MENU_ITEMS) {
      throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
        details: [
          {
            path,
            message: `Total admin menu items must not exceed ${MAX_ADMIN_MENU_ITEMS}`,
          },
        ],
      });
    }
  };

  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry) continue;
    const id = entry.id.trim();
    if (!id) continue;

    if (entry.kind === "item") {
      if (seenLeafIds.has(id)) continue;
      seenLeafIds.add(id);
      pushCount([{ key: "adminMenu" }, { key: i }]);
      normalized.push({
        id,
        kind: "item",
        visible: LOCKED_SET.has(id) ? true : Boolean(entry.visible),
      });
      continue;
    }

    if (seenGroupIds.has(id)) continue;
    seenGroupIds.add(id);

    const label = entry.label?.trim() || undefined;
    const labels = cleanLocaleLabels(entry.labels);
    if (!label && !labels) {
      throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
        details: [
          {
            path: [{ key: "adminMenu" }, { key: i }, { key: "label" }],
            message: "Admin menu group requires a label",
          },
        ],
      });
    }

    pushCount([{ key: "adminMenu" }, { key: i }]);
    const rawChildren = Array.isArray(entry.children) ? entry.children : [];
    const children: AdminMenuLeafItemConfig[] = [];
    for (let j = 0; j < rawChildren.length; j += 1) {
      const child = rawChildren[j];
      if (!child) continue;
      const childId = child.id.trim();
      if (!childId || seenLeafIds.has(childId)) continue;
      if (children.length >= MAX_ADMIN_MENU_GROUP_CHILDREN) {
        throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload", {
          details: [
            {
              path: [{ key: "adminMenu" }, { key: i }, { key: "children" }, { key: j }],
              message: `Group children must not exceed ${MAX_ADMIN_MENU_GROUP_CHILDREN}`,
            },
          ],
        });
      }
      seenLeafIds.add(childId);
      pushCount([{ key: "adminMenu" }, { key: i }, { key: "children" }, { key: j }]);
      children.push({
        id: childId,
        kind: "item",
        visible: LOCKED_SET.has(childId) ? true : Boolean(child.visible),
      });
    }

    normalized.push({
      id,
      kind: "group",
      ...(label ? { label } : {}),
      ...(labels ? { labels } : {}),
      visible: Boolean(entry.visible),
      ...(entry.collapsed ? { collapsed: true } : {}),
      children,
    });
  }

  return normalized;
}

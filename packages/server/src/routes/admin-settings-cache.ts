import type { InferOutput, UpdateSiteSettingsSchema } from "@openrin/contracts";
import type {
  AdminSettingsSection,
  SettingsBeforeSavePayload,
  SettingsCacheScope,
} from "@openrin/plugin-kernel/server";
import type { ServerPluginHost } from "../host/plugin-host.ts";

/**
 * @deprecated Legacy fallback for pre-migration settings sections that do not
 * declare `cacheScope`, `affectsPublicSite`, or `resolveCacheScope`.
 */
export const LEGACY_SITE_WIDE_SETTINGS_SECTIONS: ReadonlySet<string> = new Set([
  "r2Cache",
  "turnstile",
  "entries",
]);

function resolveSectionCacheScope(
  secId: string,
  secInput: Record<string, unknown>,
  registered: readonly AdminSettingsSection[] | undefined,
): SettingsCacheScope {
  if (registered && registered.length > 0) {
    let customScope: SettingsCacheScope | null = null;
    let sawMetadata = false;
    for (const sec of registered) {
      let scope: SettingsCacheScope | undefined;
      if (sec.resolveCacheScope) {
        scope = sec.resolveCacheScope(secInput);
        sawMetadata = true;
      } else if (sec.cacheScope !== undefined) {
        scope = sec.cacheScope;
        sawMetadata = true;
      } else if (sec.affectsPublicSite !== undefined) {
        scope = sec.affectsPublicSite ? "full" : "none";
        sawMetadata = true;
      }
      if (scope === "full") return "full";
      if (scope && scope !== "none") {
        customScope = customScope && customScope !== scope ? "full" : scope;
      }
    }
    if (sawMetadata) return customScope ?? "none";
  }

  // Legacy compat fallback for unannotated pre-migration sections
  if (LEGACY_SITE_WIDE_SETTINGS_SECTIONS.has(secId)) return "full";
  if (secId === "friends" && Object.hasOwn(secInput, "noticeMd")) return "friends";
  return "none";
}

export function resolveSettingsCacheScope(
  input: InferOutput<typeof UpdateSiteSettingsSchema>,
  sectionsList?: readonly AdminSettingsSection[],
): SettingsCacheScope {
  const hasSiteWideField =
    input.siteName !== undefined ||
    input.siteDescription !== undefined ||
    input.siteAvatar !== undefined ||
    input.siteAvatarVariants !== undefined ||
    input.siteFavicon !== undefined ||
    input.siteFaviconVariants !== undefined ||
    input.siteFooter !== undefined ||
    input.siteHead !== undefined ||
    input.pageSize !== undefined ||
    input.blurhashEnabled !== undefined ||
    input.i18n !== undefined ||
    input.navigation !== undefined;
  if (hasSiteWideField) return "full";

  const sections = input.sections ?? {};
  const sectionKeys = Object.keys(sections);
  if (sectionKeys.length === 0) return "none";

  const byId = new Map<string, AdminSettingsSection[]>();
  if (sectionsList) {
    for (const sec of sectionsList) {
      const list = byId.get(sec.id);
      if (list) list.push(sec);
      else byId.set(sec.id, [sec]);
    }
  }

  let resolvedCustom: SettingsCacheScope | null = null;
  for (const secId of sectionKeys) {
    const secInput = sections[secId];
    if (!secInput || typeof secInput !== "object" || Array.isArray(secInput)) continue;
    const scope = resolveSectionCacheScope(secId, secInput, byId.get(secId));
    if (scope === "full") return "full";
    if (scope !== "none") {
      if (resolvedCustom && resolvedCustom !== scope) return "full";
      resolvedCustom = scope;
    }
  }
  return resolvedCustom ?? "none";
}

export async function dispatchSettingsBeforeSave(
  host: ServerPluginHost | undefined,
  payload: SettingsBeforeSavePayload,
): Promise<Record<string, Record<string, unknown>>> {
  if (!host) return payload.sections;
  const result = await host.kernel.events.waterfall("settings:before-save", payload);
  return result?.sections ?? payload.sections;
}

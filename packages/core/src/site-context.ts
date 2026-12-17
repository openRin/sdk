import type { PublicSiteConfig } from "@openrin/contracts/lite";
import { DEFAULT_PUBLIC_SITE_CONFIG, parseSiteSettingsRows } from "./settings.ts";

export const SITE_SQL = "SELECT key, value_json FROM site_settings WHERE is_public = 1";

export type FastD1Client = D1Database | D1DatabaseSession;

export function getReadSession(d1: D1Database): FastD1Client {
  return typeof d1.withSession === "function" ? d1.withSession("first-unconstrained") : d1;
}

export function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such (table|column)/i.test(msg);
}

export function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function parseSiteResult(
  rows: ReadonlyArray<{ key: string; value_json: string }>,
): PublicSiteConfig {
  if (rows.length === 0) return DEFAULT_PUBLIC_SITE_CONFIG;
  return parseSiteSettingsRows(rows.map((r) => ({ key: r.key, valueJson: r.value_json })));
}

export async function fetchSiteContextFast(d1: D1Database): Promise<PublicSiteConfig> {
  const session = getReadSession(d1);
  try {
    const siteOnly = await session.prepare(SITE_SQL).all<{ key: string; value_json: string }>();
    return { ...parseSiteResult(siteOnly.results ?? []), navPages: [] };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    return DEFAULT_PUBLIC_SITE_CONFIG;
  }
}

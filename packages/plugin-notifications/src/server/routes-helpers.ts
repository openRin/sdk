import { v } from "@openrin/contracts";
import type { PluginConfigField } from "@openrin/plugin-kernel/server";
import { safeJsonParse } from "@openrin/server/utils";
import type { NotificationChannelRow } from "./dispatcher.ts";
import type { ChannelTemplatesConfig } from "./templates.ts";

export const ChannelUpsertSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  providerId: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64)),
  enabled: v.optional(v.boolean()),
  events: v.optional(v.array(v.string())),
  config: v.optional(v.record(v.string(), v.unknown())),
  templates: v.optional(v.record(v.string(), v.unknown())),
});

export const ChannelTestSchema = v.object({
  event: v.optional(v.string()),
});

export function collectSecretKeys(
  fields: readonly PluginConfigField[],
  out = new Set<string>(),
): Set<string> {
  for (const field of fields) {
    if (field.type === "secret") out.add(field.key);
    if ("fields" in field && field.fields) collectSecretKeys(field.fields, out);
  }
  return out;
}

export function maskChannelRow(row: NotificationChannelRow, secretKeys: ReadonlySet<string>) {
  const rawConfig = safeJsonParse<Record<string, unknown>>(row.config_json, {});
  const config: Record<string, unknown> = {};
  const setSecrets: string[] = [];
  for (const [key, val] of Object.entries(rawConfig)) {
    if (secretKeys.has(key)) {
      if (typeof val === "string" && val.trim().length > 0) {
        setSecrets.push(key);
      }
      config[key] = "";
    } else {
      config[key] = val;
    }
  }
  return {
    id: row.id,
    name: row.name,
    providerId: row.provider_id,
    enabled: row.enabled === 1,
    events: safeJsonParse<string[]>(row.events_json, ["*"]),
    config,
    setSecrets,
    templates: safeJsonParse<ChannelTemplatesConfig>(row.templates_json, {}),
    lastStatus: row.last_status,
    lastError: row.last_error,
    lastSentAt: row.last_sent_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mergeSecretConfig(
  prevConfig: Record<string, unknown>,
  nextConfig: Record<string, unknown>,
  secretKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...nextConfig };
  for (const key of secretKeys) {
    const incoming = merged[key];
    if (typeof incoming !== "string" || incoming.trim().length === 0) {
      if (typeof prevConfig[key] === "string" && prevConfig[key]) {
        merged[key] = prevConfig[key];
      } else {
        merged[key] = "";
      }
    } else {
      merged[key] = incoming.trim();
    }
  }
  return merged;
}

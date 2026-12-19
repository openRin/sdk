import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HEALTH_BINDING_KEYS, type HealthBindingKey } from "@openrin/contracts";
import type { RinAppConfig } from "../config.ts";
import type { PluginCodegenEntry } from "./plugins-codegen.ts";

const MIRROR_BUCKET_NAMES = new Set(["SITE_BUCKET", "MIRROR_BUCKET"]);

function extractWranglerDeclaredBindings(workspaceRoot: string): HealthBindingKey[] {
  const jsoncPath = resolve(workspaceRoot, "wrangler.jsonc");
  const jsonPath = resolve(workspaceRoot, "wrangler.json");
  const wranglerPath = existsSync(jsoncPath) ? jsoncPath : existsSync(jsonPath) ? jsonPath : null;
  if (!wranglerPath) return [];

  let parsed: Record<string, unknown>;
  try {
    const raw = readFileSync(wranglerPath, "utf8");
    const data = Bun.JSONC.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data)) return [];
    parsed = data as Record<string, unknown>;
  } catch {
    return [];
  }

  const found = new Set<HealthBindingKey>();
  if (Array.isArray(parsed.d1_databases) && parsed.d1_databases.length > 0) {
    found.add("db");
  }

  if (Array.isArray(parsed.r2_buckets)) {
    for (const entry of parsed.r2_buckets) {
      if (!entry || typeof entry !== "object") continue;
      const binding = (entry as Record<string, unknown>).binding;
      if (typeof binding !== "string" || !binding.trim()) continue;
      found.add(MIRROR_BUCKET_NAMES.has(binding.trim()) ? "siteMirror" : "r2");
    }
  }

  const queues = parsed.queues;
  if (queues && typeof queues === "object" && !Array.isArray(queues)) {
    const q = queues as Record<string, unknown>;
    if (
      (Array.isArray(q.producers) && q.producers.length > 0) ||
      (Array.isArray(q.consumers) && q.consumers.length > 0)
    ) {
      found.add("queue");
    }
  }

  if (parsed.images && typeof parsed.images === "object" && !Array.isArray(parsed.images)) {
    const binding = (parsed.images as Record<string, unknown>).binding;
    if (typeof binding === "string" && binding.trim()) {
      found.add("images");
    }
  }

  if (Array.isArray(parsed.ratelimits) && parsed.ratelimits.length > 0) {
    found.add("rateLimiter");
  }
  const unsafe = parsed.unsafe;
  if (unsafe && typeof unsafe === "object" && !Array.isArray(unsafe)) {
    const bindings = (unsafe as Record<string, unknown>).bindings;
    if (
      Array.isArray(bindings) &&
      bindings.some(
        (b) => b && typeof b === "object" && (b as Record<string, unknown>).type === "ratelimit",
      )
    ) {
      found.add("rateLimiter");
    }
  }

  if (parsed.ai && typeof parsed.ai === "object" && !Array.isArray(parsed.ai)) {
    const binding = (parsed.ai as Record<string, unknown>).binding;
    if (typeof binding === "string" && binding.trim()) {
      found.add("ai");
    }
  }

  if (
    Array.isArray(parsed.analytics_engine_datasets) &&
    parsed.analytics_engine_datasets.length > 0
  ) {
    found.add("analyticsEngine");
  }

  if (Array.isArray(parsed.send_email) && parsed.send_email.length > 0) {
    found.add("email");
  }

  return [...found];
}

export function deriveDeclaredBindings(
  workspaceRoot: string,
  pluginEntries: readonly PluginCodegenEntry[],
  appConfig: RinAppConfig = {},
): HealthBindingKey[] {
  const declared = new Set<HealthBindingKey>(["db"]);

  for (const entry of pluginEntries) {
    const caps = entry.manifest.serverCapabilities;
    if (caps?.services?.includes("queue")) {
      declared.add("queue");
    }
    for (const binding of caps?.bindings ?? []) {
      declared.add(binding);
    }
  }

  for (const binding of extractWranglerDeclaredBindings(workspaceRoot)) {
    declared.add(binding);
  }

  for (const binding of appConfig.bindings ?? []) {
    declared.add(binding);
  }

  return HEALTH_BINDING_KEYS.filter((key) => declared.has(key));
}

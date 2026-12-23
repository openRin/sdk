import { beforeEach, describe, expect, test } from "bun:test";
import { recordReadForStatement, resetProvenanceRegistry } from "@openrin/server/input-provenance";
import type { WorkerAppConfig } from "../../runtime-config.ts";
import { ensurePrivatePluginPrefixesRegistered } from "../provenance.ts";

describe("ensurePrivatePluginPrefixesRegistered", () => {
  beforeEach(() => {
    resetProvenanceRegistry();
  });

  test("registers affectsPublicSite: false plugin table prefixes without booting ServerPluginHost", () => {
    const config = {
      serverPlugins: [
        {
          id: "analytics-insights",
          manifest: {
            id: "analytics-insights",
            name: "Analytics Insights",
            affectsPublicSite: false,
          },
          load: () => ({ id: "analytics-insights", apply() {} }),
        },
        {
          id: "friends",
          manifest: { id: "friends", name: "Friends" },
          load: () => ({ id: "friends", apply() {} }),
        },
      ],
    } as unknown as WorkerAppConfig;

    ensurePrivatePluginPrefixesRegistered(config);

    const deps = new Set<string>();
    recordReadForStatement("SELECT id FROM plugin_analytics_insights_events", [], null, deps);
    recordReadForStatement("SELECT id FROM plugin_friends_items", [], null, deps);

    expect(deps.has("table:plugin_analytics_insights_events")).toBe(false);
    expect(deps.has("table:plugin_friends_items")).toBe(true);
  });
});

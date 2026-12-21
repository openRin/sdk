import { afterEach, describe, expect, test } from "bun:test";
import {
  ADMIN_CONSOLE_PLUGIN_ID,
  isCoreAdminPluginId,
  type RegisteredAdminSlotItem,
  resetAdminPluginMeta,
  setAdminPluginRuntimeList,
} from "@openrin/admin-runtime";
import type { PluginRuntimeInfoDTO } from "@openrin/contracts";
import { groupSettingsSections, resolveSettingsSections } from "../admin/settings-nav.ts";

const DummyComponent = () => null;

function makeSlot(
  overrides: Partial<RegisteredAdminSlotItem> & { id: string },
): RegisteredAdminSlotItem {
  return {
    component: DummyComponent,
    order: 10,
    ...overrides,
  };
}

function makePluginInfo(
  id: string,
  name: string,
  community: boolean,
  locked = false,
): PluginRuntimeInfoDTO {
  return {
    id,
    name,
    description: "",
    kind: "plugin",
    version: "1.0.0",
    enabled: true,
    locked,
    community,
    state: "active",
    providedServices: [],
    requiredServices: [],
    optionalServices: [],
    ownedTables: [],
    pendingMigrations: [],
    configSchema: [],
    config: {},
  };
}

describe("settings-nav core vs plugin grouping", () => {
  afterEach(() => {
    resetAdminPluginMeta();
  });

  test("forces external/community plugin settings into extensions group while keeping core plugins in declared groups", () => {
    setAdminPluginRuntimeList([
      makePluginInfo("admin-console", "Admin Console", false, true),
      makePluginInfo("media", "Media", false),
      makePluginInfo("mailbox", "Mailbox", true),
    ]);

    const slots: RegisteredAdminSlotItem[] = [
      makeSlot({ id: "general-settings", pluginId: "admin-console", group: "general" }),
      makeSlot({ id: "media-storage", pluginId: "media", group: "content" }),
      makeSlot({ id: "mailbox-settings", pluginId: "mailbox", group: "content" }),
    ];

    const resolved = resolveSettingsSections(slots, "en", () => undefined);
    expect(resolved.map((s) => [s.id, s.group])).toEqual([
      ["general-settings", "general"],
      ["media-storage", "content"],
      ["mailbox-settings", "extensions"],
    ]);

    const { groups } = groupSettingsSections(resolved, "");
    expect(groups.map((g) => g.group)).toEqual(["general", "content", "extensions"]);
    expect(groups[2]?.items.map((i) => i.id)).toEqual(["mailbox-settings"]);
  });

  test("keeps admin-console slots in core groups even before runtime metadata loads", () => {
    const resolved = resolveSettingsSections(
      [makeSlot({ id: "general-settings", pluginId: "admin-console", group: "general" })],
      "en",
      () => undefined,
    );
    expect(resolved[0]?.group).toBe("general");
  });

  test("ADMIN_CONSOLE_PLUGIN_ID and isCoreAdminPluginId identify core console slots", () => {
    expect(ADMIN_CONSOLE_PLUGIN_ID).toBe("admin-console");
    expect(isCoreAdminPluginId(undefined)).toBe(true);
    expect(isCoreAdminPluginId("admin-console")).toBe(true);
    expect(isCoreAdminPluginId("mailbox")).toBe(false);
  });
});

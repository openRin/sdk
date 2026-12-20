import { describe, expect, test } from "bun:test";
import { groupAdminNavItems } from "../components/admin-nav-groups.ts";

describe("groupAdminNavItems", () => {
  test("groups core site, external plugins, and system built-ins cleanly", () => {
    const items = [
      { id: "settings", section: "system", order: 40, pluginId: "admin-console" },
      { id: "themes", section: "appearance", order: 10, pluginId: "themes" },
      { id: "mailbox", section: "content", order: 30, pluginId: "plugin-mailbox" },
      { id: "entries", section: "content", order: 10, pluginId: "entries" },
      { id: "dashboard", section: "overview", order: 1, pluginId: "admin-console" },
      { id: "demo", section: "system", order: 50, pluginId: "plugin-demo-mode" },
      { id: "modules", section: "system", order: 10, pluginId: "modules" },
    ];

    const externalSet = new Set(["plugin-mailbox", "plugin-demo-mode"]);
    const groups = groupAdminNavItems(items, (id) => externalSet.has(id));

    expect(groups.map((g) => [g.id, g.titleKey, g.items.map((i) => i.id)])).toEqual([
      ["core", undefined, ["dashboard", "entries", "themes"]],
      ["plugins", "admin.navGroupPlugins", ["mailbox", "demo"]],
      ["system", "admin.navGroupSystem", ["modules", "settings"]],
    ]);
  });

  test("omits empty plugins and system groups and never treats admin-console as external", () => {
    const items = [
      { id: "dashboard", section: "overview", order: 1, pluginId: "admin-console" },
      { id: "entries", section: "content", order: 10, pluginId: "entries" },
    ];
    const groups = groupAdminNavItems(items, () => true);
    expect(groups.map((g) => g.id)).toEqual(["core", "plugins"]);
    expect(groups[0]?.items.map((i) => i.id)).toEqual(["dashboard"]);
    expect(groups[1]?.items.map((i) => i.id)).toEqual(["entries"]);
  });
});

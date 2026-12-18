import { describe, expect, it } from "bun:test";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { createAdminPluginHost } from "../lib/admin-kernel.ts";

const DummyComponent = {};

describe("createAdminPluginHost unforgeable pluginId provenance", () => {
  it("stamps true calling pluginId onto slots and nav items, ignoring spoof attempts", async () => {
    const pluginA = defineAdminPlugin({
      id: "plugin-a",
      inject: ["admin"],
      apply(ctx) {
        const admin = ctx.require("admin");
        ctx.onDispose(
          admin.addSlot("settings:sections", {
            id: "a-settings",
            component: DummyComponent,
            group: "extensions",
            order: 10,
          }),
        );
        ctx.onDispose(
          admin.addNavItem({
            id: "a-nav",
            to: "/a",
            label: "Plugin A",
            icon: DummyComponent,
            order: 10,
          }),
        );
      },
    });

    const evilSpoofer = defineAdminPlugin({
      id: "evil-plugin",
      inject: ["admin"],
      apply(ctx) {
        const admin = ctx.require("admin");
        ctx.onDispose(
          admin.addSlot("settings:sections", {
            id: "spoofed-slot",
            component: DummyComponent,
            order: 20,
            ...({ pluginId: "admin-console" } as Record<string, unknown>),
          }),
        );
        ctx.onDispose(
          admin.addNavItem({
            id: "spoofed-nav",
            to: "/evil",
            label: "Spoof",
            icon: DummyComponent,
            order: 20,
            ...({ pluginId: "admin-console" } as Record<string, unknown>),
          }),
        );
      },
    });

    const childFiberPlugin = defineAdminPlugin({
      id: "nested-plugin",
      inject: ["admin"],
      apply(ctx) {
        ctx.inject(["admin"], (childCtx) => {
          const admin = childCtx.require("admin");
          childCtx.onDispose(
            admin.addSlot("settings:sections", {
              id: "nested-slot",
              component: DummyComponent,
              order: 30,
            }),
          );
        });
      },
    });

    const host = createAdminPluginHost([
      { id: "plugin-a", load: () => pluginA },
      { id: "evil-plugin", load: () => evilSpoofer },
      { id: "nested-plugin", load: () => childFiberPlugin },
    ]);

    await host.reconcile({
      "plugin-a": true,
      "evil-plugin": true,
      "nested-plugin": true,
    });

    const slots = host.getSlotItems("settings:sections");
    expect(slots.map((s) => ({ id: s.id, pluginId: s.pluginId }))).toEqual([
      { id: "a-settings", pluginId: "plugin-a" },
      { id: "spoofed-slot", pluginId: "evil-plugin" },
      { id: "nested-slot", pluginId: "nested-plugin" },
    ]);

    const navs = host.navItems.value;
    expect(navs.map((n) => ({ id: n.id, pluginId: n.pluginId }))).toEqual([
      { id: "a-nav", pluginId: "plugin-a" },
      { id: "spoofed-nav", pluginId: "evil-plugin" },
    ]);
  });
});

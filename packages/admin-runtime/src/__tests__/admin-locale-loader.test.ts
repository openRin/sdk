import { afterEach, describe, expect, test } from "bun:test";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import {
  ensureAdminPluginLocalesLoaded,
  initAdminPluginHost,
  reconcileAdminPlugins,
} from "../lib/admin-kernel.ts";
import {
  ensureAdminLocaleLoaded,
  getAdminLocale,
  setAdminLocale,
  useAdminI18n,
} from "../lib/i18n.ts";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("admin-runtime addLocaleLoader", () => {
  afterEach(() => {
    initAdminPluginHost([]);
  });

  test("lazily loads only active locale, caches loaded locales, and awaits before locale flip", async () => {
    await setAdminLocale("en");
    const calls: string[] = [];
    const jaDeferred = createDeferred<Record<string, unknown>>();

    const plugin = defineAdminPlugin({
      id: "demo-lazy-i18n",
      apply(ctx) {
        const admin = ctx.require("admin");
        ctx.onDispose(
          admin.addLocaleLoader(async (locale) => {
            calls.push(locale);
            if (locale === "en") return { demoLazy: { greeting: "Hello" } };
            if (locale === "ja") return jaDeferred.promise;
            return { demoLazy: { greeting: "你好" } };
          }),
        );
      },
    });

    initAdminPluginHost([{ id: plugin.id, load: () => plugin }]);
    await reconcileAdminPlugins({ [plugin.id]: true });

    // Base "en" translator was already cached by setAdminLocale("en") above;
    // ensureAdminLocaleLoaded("en") must still await the newly registered plugin loader.
    await ensureAdminLocaleLoaded("en");

    const { tryT } = useAdminI18n();
    expect(calls).toEqual(["en"]);
    expect(tryT("demoLazy.greeting")).toBe("Hello");

    // Calling again should hit cache without re-invoking loader
    await ensureAdminLocaleLoaded("en");
    expect(calls).toEqual(["en"]);

    // Switching locale must await the plugin loader BEFORE activeLocale flips
    const switchPromise = setAdminLocale("ja");
    await Promise.resolve();
    expect(getAdminLocale()).toBe("en");
    expect(calls).toEqual(["en", "ja"]);

    jaDeferred.resolve({ demoLazy: { greeting: "こんにちは" } });
    await switchPromise;

    expect(getAdminLocale()).toBe("ja");
    expect(tryT("demoLazy.greeting")).toBe("こんにちは");
  });

  test("deduplicates concurrent loads for the same loader and locale", async () => {
    await setAdminLocale("en");
    let zhCalls = 0;
    const zhDeferred = createDeferred<Record<string, unknown>>();

    const plugin = defineAdminPlugin({
      id: "demo-dedupe",
      apply(ctx) {
        const admin = ctx.require("admin");
        ctx.onDispose(
          admin.addLocaleLoader(async (locale) => {
            if (locale === "zh-CN") {
              zhCalls += 1;
              return zhDeferred.promise;
            }
            return { demoDedupe: { label: "EN" } };
          }),
        );
      },
    });

    initAdminPluginHost([{ id: plugin.id, load: () => plugin }]);
    await reconcileAdminPlugins({ [plugin.id]: true });

    const p1 = ensureAdminPluginLocalesLoaded("zh-CN");
    const p2 = ensureAdminPluginLocalesLoaded("zh-CN");
    const p3 = ensureAdminLocaleLoaded("zh-CN");

    await Promise.resolve();
    expect(zhCalls).toBe(1);

    zhDeferred.resolve({ demoDedupe: { label: "中文" } });
    await Promise.all([p1, p2, p3]);
    await setAdminLocale("zh-CN");

    const { tryT } = useAdminI18n();
    expect(tryT("demoDedupe.label")).toBe("中文");
    expect(zhCalls).toBe(1);
  });

  test("cleans up loaded messages on dispose and ignores late-resolving in-flight promises", async () => {
    await setAdminLocale("en");
    const lateJaDeferred = createDeferred<Record<string, unknown>>();

    const plugin = defineAdminPlugin({
      id: "demo-dispose",
      apply(ctx) {
        const admin = ctx.require("admin");
        ctx.onDispose(
          admin.addLocaleLoader(async (locale) => {
            if (locale === "en") return { demoDispose: { title: "Active" } };
            if (locale === "ja") return lateJaDeferred.promise;
            return undefined;
          }),
        );
      },
    });

    initAdminPluginHost([{ id: plugin.id, load: () => plugin }]);
    await reconcileAdminPlugins({ [plugin.id]: true });
    await ensureAdminLocaleLoaded("en");

    const { tryT } = useAdminI18n();
    expect(tryT("demoDispose.title")).toBe("Active");

    // Kick off an in-flight load for "ja", then disable/dispose the plugin before it resolves
    const inFlightJa = ensureAdminPluginLocalesLoaded("ja");
    await reconcileAdminPlugins({ [plugin.id]: false });

    // Already-loaded "en" messages must be removed immediately
    expect(tryT("demoDispose.title")).toBeUndefined();

    // Now resolve the late promise — it must NOT leak messages into the registry
    lateJaDeferred.resolve({ demoDispose: { title: "Leaked JA" } });
    await inFlightJa;
    await setAdminLocale("ja");
    expect(tryT("demoDispose.title")).toBeUndefined();
  });
});

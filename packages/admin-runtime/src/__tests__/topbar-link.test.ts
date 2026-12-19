import { afterEach, describe, expect, test } from "bun:test";
import { effectScope, nextTick, ref } from "vue";
import {
  setTopbarPublicLink,
  type TopbarPublicLinkOverride,
  topbarPublicLink,
  useTopbarPublicLink,
} from "../lib/topbar-link.ts";

describe("topbarPublicLink state & composable", () => {
  afterEach(() => {
    setTopbarPublicLink(null);
  });

  test("setTopbarPublicLink sets and clears the override", () => {
    expect(topbarPublicLink.value).toBeNull();
    const override: TopbarPublicLinkOverride = {
      href: "/post/hello",
      label: "View Page",
      title: "/post/hello",
      icon: "external-link",
    };
    setTopbarPublicLink(override);
    expect(topbarPublicLink.value).toEqual(override);
    setTopbarPublicLink(null);
    expect(topbarPublicLink.value).toBeNull();
  });

  test("useTopbarPublicLink updates reactively and clears when source becomes null", async () => {
    const source = ref<TopbarPublicLinkOverride | null>({
      href: "/post/first",
      label: "View Page",
      icon: "external-link",
    });

    const scope = effectScope();
    scope.run(() => {
      useTopbarPublicLink(source);
    });

    expect(topbarPublicLink.value?.href).toBe("/post/first");

    source.value = { href: "/post/second", label: "View Page", icon: "external-link" };
    await nextTick();
    expect(topbarPublicLink.value?.href).toBe("/post/second");

    source.value = null;
    await nextTick();
    expect(topbarPublicLink.value).toBeNull();

    scope.stop();
  });

  test("owner-token isolation prevents stale owner from clearing a newer owner's override", async () => {
    const sourceA = ref<TopbarPublicLinkOverride | null>({
      href: "/post/stale",
      label: "Stale",
      icon: "external-link",
    });
    const scopeA = effectScope();
    scopeA.run(() => {
      useTopbarPublicLink(sourceA);
    });
    expect(topbarPublicLink.value?.href).toBe("/post/stale");

    const sourceB = ref<TopbarPublicLinkOverride | null>({
      href: "/post/new",
      label: "New",
      icon: "external-link",
    });
    const scopeB = effectScope();
    scopeB.run(() => {
      useTopbarPublicLink(sourceB);
    });
    expect(topbarPublicLink.value?.href).toBe("/post/new");

    // Stale owner clearing itself must not clobber active owner B
    sourceA.value = null;
    await nextTick();
    expect(topbarPublicLink.value?.href).toBe("/post/new");

    // Active owner B clearing itself clears the override
    sourceB.value = null;
    await nextTick();
    expect(topbarPublicLink.value).toBeNull();

    scopeA.stop();
    scopeB.stop();
  });
});

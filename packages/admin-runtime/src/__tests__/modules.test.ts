import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { initAdminPluginHost } from "../lib/admin-kernel.ts";
import {
  getRegisteredAvatarUploader,
  registerAvatarUploader,
  useAvatarUpload,
} from "../lib/avatar-upload.ts";
import {
  hasLoadedModuleStates,
  isModuleEnabled,
  moduleStates,
  setModuleStates,
} from "../lib/modules.ts";

describe("isModuleEnabled", () => {
  beforeEach(() => {
    hasLoadedModuleStates.value = false;
    moduleStates.value = {};
  });

  test("returns true for unknown modules before module states are loaded", () => {
    expect(hasLoadedModuleStates.value).toBe(false);
    expect(isModuleEnabled("media")).toBe(true);
    moduleStates.value = { media: false };
    expect(isModuleEnabled("media")).toBe(false);
  });

  test("requires explicit true once module states are loaded", async () => {
    await setModuleStates({ auth: true, comments: false });
    expect(hasLoadedModuleStates.value).toBe(true);
    expect(isModuleEnabled("auth")).toBe(true);
    expect(isModuleEnabled("comments")).toBe(false);
    expect(isModuleEnabled("media")).toBe(false);
  });
});

describe("useAvatarUpload", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    hasLoadedModuleStates.value = false;
    moduleStates.value = {};
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  test("uploads to /api/v1/admin/assets/upload when media module is not enabled", async () => {
    await setModuleStates({ auth: true });
    let capturedUrl = "";
    let capturedMethod = "";
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedMethod = init?.method ?? "";
      return new Response(JSON.stringify({ url: "/blob/_site/abc123.png" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const { uploadAvatar } = useAvatarUpload();
    const file = new File(["png"], "avatar.png", { type: "image/png" });
    const url = await uploadAvatar(file);
    expect(capturedUrl).toBe("/api/v1/admin/assets/upload");
    expect(capturedMethod).toBe("POST");
    expect(url).toBe("/blob/_site/abc123.png");
  });

  test("falls back to /api/v1/admin/assets/upload even when media module is enabled without registered uploader", async () => {
    await setModuleStates({ auth: true, media: true });
    let capturedUrl = "";
    globalThis.fetch = (async (input: string | URL | Request) => {
      capturedUrl = String(input);
      return new Response(JSON.stringify({ url: "/blob/_site/avatar.png" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const { uploadAvatar } = useAvatarUpload();
    const file = new File(["png"], "avatar.png", { type: "image/png" });
    const url = await uploadAvatar(file);
    expect(capturedUrl).toBe("/api/v1/admin/assets/upload");
    expect(url).toBe("/blob/_site/avatar.png");
  });

  test("registerAvatarUploader overrides fallback and disposer restores cleanly", async () => {
    await setModuleStates({ auth: true, media: true });
    const dispose1 = registerAvatarUploader(async (f) => `/custom-1/${f.name}`);
    expect(getRegisteredAvatarUploader()).not.toBeNull();
    expect(await useAvatarUpload().uploadAvatar(new File(["x"], "a.png"))).toBe("/custom-1/a.png");

    // Replacing uploader: old disposer must not clear the new uploader
    const dispose2 = registerAvatarUploader(async (f) => `/custom-2/${f.name}`);
    dispose1();
    expect(await useAvatarUpload().uploadAvatar(new File(["x"], "b.png"))).toBe("/custom-2/b.png");

    dispose2();
    expect(getRegisteredAvatarUploader()).toBeNull();
  });

  test("kernel avatarUploader service overrides default upload when registered", async () => {
    await setModuleStates({ auth: true });
    const host = initAdminPluginHost([]);
    const dispose = host.kernel.provide("avatarUploader", async (f) => `/kernel/${f.name}`);
    try {
      expect(await useAvatarUpload().uploadAvatar(new File(["x"], "k.png"))).toBe("/kernel/k.png");
    } finally {
      dispose();
    }
  });
});

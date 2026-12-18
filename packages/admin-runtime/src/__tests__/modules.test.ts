import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { useAvatarUpload } from "../lib/avatar-upload.ts";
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

  test("uploads to /api/v1/admin/media/upload when media module is enabled", async () => {
    await setModuleStates({ auth: true, media: true });
    let capturedUrl = "";
    globalThis.fetch = (async (input: string | URL | Request) => {
      capturedUrl = String(input);
      return new Response(JSON.stringify({ item: { url: "/blob/media/avatar.webp" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const { uploadAvatar } = useAvatarUpload();
    const file = new File(["png"], "avatar.png", { type: "image/png" });
    const url = await uploadAvatar(file);
    expect(capturedUrl).toBe("/api/v1/admin/media/upload");
    expect(url).toBe("/blob/media/avatar.webp");
  });
});

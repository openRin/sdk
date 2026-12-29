import { describe, expect, test } from "bun:test";
import { serveLiveBootScript } from "@openrin/edge-core/live";
import type { RinEnv } from "@openrin/server";
import { handleLiveRequest } from "../../handlers/live.ts";

describe("handleLiveRequest", () => {
  test("short-circuits GET /_live/boot.js without touching D1", async () => {
    let dbTouched = false;
    const guardDb = {
      batch() {
        dbTouched = true;
        throw new Error("D1 batch must not be called for /_live/boot.js");
      },
      prepare() {
        dbTouched = true;
        throw new Error("D1 prepare must not be called for /_live/boot.js");
      },
    } as unknown as D1Database;

    const expected = serveLiveBootScript();
    const res = await handleLiveRequest(new Request("https://example.test/_live/boot.js"), {
      DB: guardDb,
    } as RinEnv);

    expect(dbTouched).toBe(false);
    expect(res.status).toBe(expected.status);
    expect(res.headers.get("content-type")).toBe(expected.headers.get("content-type"));
    expect(res.headers.get("cache-control")).toBe(expected.headers.get("cache-control"));
    expect(await res.text()).toBe(await expected.text());
  });

  test("does not serve boot script on non-GET methods", async () => {
    const res = await handleLiveRequest(
      new Request("https://example.test/_live/boot.js", { method: "POST" }),
      {} as RinEnv,
    );
    expect(res.status).toBe(404);
  });
});

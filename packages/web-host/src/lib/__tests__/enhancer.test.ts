import { describe, expect, test } from "bun:test";
import { buildBeaconPayload } from "../../client/enhancer-core.ts";
import { bindProseUnlockListener, type ProseUnlockDocument } from "../prose-unlock.ts";
import { runWhenVisible, type VisibilityDocument } from "../visit-beacon.ts";

describe("enhancer visit visibility gating", () => {
  test("runWhenVisible runs immediately when visible and defers until visibilitychange otherwise", () => {
    let calls = 0;
    const visibleDoc: VisibilityDocument = {
      visibilityState: "visible",
      addEventListener() {
        throw new Error("should not attach listener when already visible");
      },
    };
    runWhenVisible(visibleDoc, () => {
      calls += 1;
    });
    expect(calls).toBe(1);

    let state = "prerender";
    const listeners = new Set<() => void>();
    const hiddenDoc: VisibilityDocument = {
      get visibilityState() {
        return state;
      },
      addEventListener(_type, listener) {
        listeners.add(listener);
      },
      removeEventListener(_type, listener) {
        listeners.delete(listener);
      },
    };

    runWhenVisible(hiddenDoc, () => {
      calls += 1;
    });
    expect(calls).toBe(1);
    expect(listeners.size).toBe(1);

    // Transitioning to hidden still does not fire
    state = "hidden";
    for (const listener of [...listeners]) listener();
    expect(calls).toBe(1);
    expect(listeners.size).toBe(1);

    // Transitioning to visible fires once and removes listener
    state = "visible";
    for (const listener of [...listeners]) listener();
    expect(calls).toBe(2);
    expect(listeners.size).toBe(0);
  });

  test("bindProseUnlockListener attaches rin:prose-unlocked once per document", () => {
    const handlers = new Map<string, Set<() => void>>();
    const doc: ProseUnlockDocument = {
      addEventListener(type, listener) {
        let set = handlers.get(type);
        if (!set) {
          set = new Set();
          handlers.set(type, set);
        }
        set.add(listener);
      },
    };

    let runs = 0;
    expect(
      bindProseUnlockListener(doc, () => {
        runs += 1;
      }),
    ).toBe(true);
    expect(
      bindProseUnlockListener(doc, () => {
        runs += 1;
      }),
    ).toBe(false);
    expect(handlers.get("rin:prose-unlocked")?.size).toBe(1);

    for (const fn of handlers.get("rin:prose-unlocked") ?? []) fn();
    expect(runs).toBe(1);
  });

  test("buildBeaconPayload attaches referer without overriding explicit payload referer", () => {
    expect(buildBeaconPayload("/post/a", '{"entryId":1}', "https://example.com/from")).toEqual({
      path: "/post/a",
      entryId: 1,
      referer: "https://example.com/from",
    });
    expect(
      buildBeaconPayload(
        "/post/a",
        '{"entryId":1,"referer":"https://custom.example/x"}',
        "https://example.com/from",
      ),
    ).toEqual({
      path: "/post/a",
      entryId: 1,
      referer: "https://custom.example/x",
    });
    expect(buildBeaconPayload("/archive", undefined, undefined)).toEqual({ path: "/archive" });
    expect(buildBeaconPayload("/archive", "{bad-json", "https://example.com/from")).toBeNull();
  });
});

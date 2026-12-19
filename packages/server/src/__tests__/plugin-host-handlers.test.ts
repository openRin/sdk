import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { runHostHandlers } from "../host/plugin-host-snapshot.ts";

describe("runHostHandlers", () => {
  const spies: Array<{ mockRestore: () => void }> = [];

  function mockConsoleError() {
    const spy = spyOn(console, "error").mockImplementation(() => {});
    spies.push(spy);
    return spy;
  }

  afterEach(() => {
    while (spies.length > 0) {
      spies.pop()?.mockRestore();
    }
  });

  test("logs error name, message, bare stack, and nested cause as a single formatted string", async () => {
    const errorSpy = mockConsoleError();
    const rootCause = new Error("SQLITE_CONSTRAINT: unique email");
    const dbErr = new Error("Failed query", { cause: rootCause });
    dbErr.name = "D1_ERROR";
    dbErr.stack =
      "    at D1DatabaseSessionAlwaysPrimary._sendOrThrow (cloudflare:d1:10:5)\n    at handleEmail (plugin.ts:42:9)";

    const handlers = new Map<string, (ctx: { id: string }) => Promise<void> | void>([
      [
        "mailbox:receive",
        () => {
          throw dbErr;
        },
      ],
    ]);

    const count = await runHostHandlers(handlers, { id: "msg-1" }, "email");

    expect(count).toBe(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]).toHaveLength(1);
    const logged = String(errorSpy.mock.calls[0]?.[0]);
    expect(logged).toContain(
      "[plugin:mailbox:receive] email handler error: D1_ERROR: Failed query",
    );
    expect(logged).toContain("at D1DatabaseSessionAlwaysPrimary._sendOrThrow");
    expect(logged).toContain("Caused by: Error: SQLITE_CONSTRAINT: unique email");
  });

  test("avoids duplicating error header when stack already begins with name and message", async () => {
    const errorSpy = mockConsoleError();
    const err = new TypeError("invalid payload");
    err.stack = "TypeError: invalid payload\n    at parseBody (handler.ts:12:3)";

    const handlers = new Map([
      [
        "webhook",
        () => {
          throw err;
        },
      ],
    ]);

    await runHostHandlers(handlers, undefined, "queue");

    const logged = String(errorSpy.mock.calls[0]?.[0]);
    const occurrences = logged.split("TypeError: invalid payload").length - 1;
    expect(occurrences).toBe(1);
    expect(logged).toContain("at parseBody (handler.ts:12:3)");
  });

  test("bounds nested and cyclic cause chains to depth 2", async () => {
    const errorSpy = mockConsoleError();
    const deep = new Error("level-3-omitted");
    const mid = new Error("level-2-included", { cause: deep });
    const inner = new Error("level-1-included", { cause: mid });
    const outer = new Error("level-0-included", { cause: inner });

    const cyclic = new Error("cyclic-root");
    cyclic.cause = cyclic;

    const handlers = new Map([
      [
        "deep",
        () => {
          throw outer;
        },
      ],
      [
        "cyclic",
        () => {
          throw cyclic;
        },
      ],
    ]);

    const count = await runHostHandlers(handlers, undefined, "cron");

    expect(count).toBe(2);
    expect(errorSpy).toHaveBeenCalledTimes(2);
    const deepLogged = String(errorSpy.mock.calls[0]?.[0]);
    expect(deepLogged).toContain("level-0-included");
    expect(deepLogged).toContain("level-1-included");
    expect(deepLogged).toContain("level-2-included");
    expect(deepLogged).not.toContain("level-3-omitted");

    const cyclicLogged = String(errorSpy.mock.calls[1]?.[0]);
    expect(cyclicLogged.split("Caused by:").length - 1).toBe(2);
  });

  test("logs non-Error thrown values cleanly", async () => {
    const errorSpy = mockConsoleError();
    const handlers = new Map([
      [
        "str",
        () => {
          throw "boom string";
        },
      ],
      [
        "num",
        () => {
          throw 404;
        },
      ],
      [
        "nil",
        () => {
          throw null;
        },
      ],
    ]);

    const count = await runHostHandlers(handlers, undefined, "cron");

    expect(count).toBe(3);
    expect(errorSpy).toHaveBeenCalledTimes(3);
    expect(errorSpy.mock.calls[0]).toEqual(["[plugin:str] cron handler error: boom string"]);
    expect(errorSpy.mock.calls[1]).toEqual(["[plugin:num] cron handler error: 404"]);
    expect(errorSpy.mock.calls[2]).toEqual(["[plugin:nil] cron handler error: null"]);
  });

  test("continues executing remaining handlers after one throws and returns handlers.size", async () => {
    const errorSpy = mockConsoleError();
    const calls: string[] = [];
    const handlers = new Map<string, (ctx: string) => Promise<void> | void>([
      [
        "first",
        async (ctx) => {
          calls.push(`first:${ctx}`);
        },
      ],
      [
        "failing",
        async (ctx) => {
          calls.push(`failing:${ctx}`);
          throw new Error("handler boom");
        },
      ],
      [
        "third",
        (ctx) => {
          calls.push(`third:${ctx}`);
        },
      ],
    ]);

    const count = await runHostHandlers(handlers, "tick", "cron");

    expect(count).toBe(3);
    expect(calls).toEqual(["first:tick", "failing:tick", "third:tick"]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain(
      "[plugin:failing] cron handler error: Error: handler boom",
    );
  });
});

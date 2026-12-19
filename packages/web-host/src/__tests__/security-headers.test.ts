import { describe, expect, test } from "bun:test";
import type { RinEnv } from "@openrin/server";
import { createWorkerHandler } from "../worker.ts";

describe("web-host default security headers", () => {
  test("restricts framing and permissions headers strictly to /admin and /admin/*", async () => {
    const handler = createWorkerHandler({
      hooks: {
        extraRoutes: [
          {
            name: "test-public-html",
            match: ({ pathname }: { pathname: string }) => pathname === "/public-test",
            handle: () =>
              new Response("<!doctype html><html><body>Public</body></html>", {
                headers: { "Content-Type": "text/html; charset=utf-8" },
              }),
          },
        ],
      },
    } as never);

    const env = {
      DB: {} as D1Database,
      ASSETS: {
        fetch: async () =>
          new Response("<!doctype html><html><body>Admin</body></html>", {
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
      },
    } as unknown as RinEnv;

    const call = (url: string) =>
      handler.fetch!(
        new Request(url) as unknown as Request<unknown, IncomingRequestCfProperties>,
        env,
        {} as ExecutionContext,
      );

    const publicRes = await call("https://blog.example/public-test");
    expect(publicRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(publicRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(publicRes.headers.get("x-frame-options")).toBeNull();
    expect(publicRes.headers.get("content-security-policy")).toBeNull();
    expect(publicRes.headers.get("permissions-policy")).toBeNull();

    const adminRedirectRes = await call("https://blog.example/admin");
    expect(adminRedirectRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(adminRedirectRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(adminRedirectRes.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=()",
    );

    const adminRes = await call("https://blog.example/admin/");
    expect(adminRes.status).toBe(200);
    expect(adminRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(adminRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(adminRes.headers.get("x-frame-options")).toBe("DENY");
    expect(adminRes.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(adminRes.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=()",
    );

    const adminSubRes = await call("https://blog.example/admin/settings");
    expect(adminSubRes.headers.get("x-frame-options")).toBe("DENY");
    expect(adminSubRes.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(adminSubRes.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=()",
    );
  });
});

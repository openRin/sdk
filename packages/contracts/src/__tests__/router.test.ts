import { describe, expect, test } from "bun:test";
import { Router } from "../router.ts";

describe("Micro-Fetch Router", () => {
  test("handles nested mounts, overlapping mount prefixes, and middleware order", async () => {
    const root = new Router();
    const trace: string[] = [];

    root.use("*", async (c, next) => {
      trace.push("root-mw-before");
      c.header("X-Root", "1");
      await next();
      c.header("X-After", "done");
      trace.push("root-mw-after");
    });

    const mountA = new Router();
    mountA.get("/first", (c) => c.json({ from: "A" }));

    const mountB = new Router();
    mountB.get("/second/:id", (c) => c.json({ from: "B", id: c.req.param("id") }));

    const api = new Router();
    api.route("/v1/plugins", mountA);
    api.route("/v1/plugins", mountB);
    root.route("/api", api);

    const res = await root.fetch(
      new Request("http://localhost/api/v1/plugins/second/hello%20world"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Root")).toBe("1");
    expect(res.headers.get("X-After")).toBe("done");
    expect(await res.json()).toEqual({ from: "B", id: "hello world" });
    expect(trace).toEqual(["root-mw-before", "root-mw-after"]);
  });

  test("handles immutable Response headers, query params, wildcards, and sync/async beforeDispatch", async () => {
    const app = new Router();
    let bdCount = 0;
    app.beforeDispatch(() => {
      bdCount++;
    });
    app.use("*", async (c, next) => {
      await next();
      c.header("X-Immutable-Test", "ok");
    });
    app.get("/redirect", () => Response.redirect("https://example.com/", 302));
    app.get("/files/*", (c) => c.json({ path: c.req.path, q: c.req.query("v") }));

    const r1 = await app.fetch(new Request("http://localhost/redirect"));
    expect(r1.status).toBe(302);
    expect(r1.headers.get("X-Immutable-Test")).toBe("ok");

    const r2 = await app.fetch(new Request("http://localhost/files/a/b/c?v=42"));
    expect(r2.status).toBe(200);
    expect(await r2.json()).toEqual({ path: "/files/a/b/c", q: "42" });
    expect(bdCount).toBe(2);
  });

  test("preserves declaration order when all() precedes method-specific static route across cold and warm hits", async () => {
    const app = new Router();
    app.all("/foo", (c) => c.text("all"));
    app.get("/foo", (c) => c.text("get"));

    for (let i = 0; i < 4; i++) {
      const res = await app.fetch(new Request("http://localhost/foo"));
      expect(await res.text()).toBe("all");
    }
  });

  test("indexes warm mounts by first segment without invoking unrelated lazy loaders", async () => {
    const app = new Router();
    let alphaLoads = 0;
    let betaLoads = 0;

    app.lazy("/alpha", async () => {
      alphaLoads++;
      const r = new Router();
      r.get("/ping", (c) => c.text("alpha"));
      return r;
    });
    app.lazy("/beta/v1", async () => {
      betaLoads++;
      const r = new Router();
      r.get("/ping", (c) => c.text("beta-v1"));
      return r;
    });
    app.lazy("/beta", async () => {
      betaLoads++;
      const r = new Router();
      r.get("/other", (c) => c.text("beta-other"));
      return r;
    });

    // Warm up router + verify segment isolation
    expect((await app.fetch(new Request("http://localhost/missing"))).status).toBe(404);
    expect((await app.fetch(new Request("http://localhost/missing"))).status).toBe(404);
    expect(alphaLoads).toBe(0);
    expect(betaLoads).toBe(0);

    expect(await (await app.fetch(new Request("http://localhost/beta/v1/ping"))).text()).toBe(
      "beta-v1",
    );
    expect(alphaLoads).toBe(0);
    expect(betaLoads).toBe(1);

    expect(await (await app.fetch(new Request("http://localhost/beta/other"))).text()).toBe(
      "beta-other",
    );
    expect(alphaLoads).toBe(0);
    expect(betaLoads).toBe(2);
  });

  test("preserves order when mounts are mixed with dynamic routes or root mount", async () => {
    const app = new Router();
    app.get("/api/:id", (c) => c.text(`dyn:${c.req.param("id")}`));
    const sub = new Router();
    sub.get("/hello", (c) => c.text("sub-hello"));
    app.route("/sub", sub);
    const rootSub = new Router();
    rootSub.get("/root-only", (c) => c.text("root-only"));
    app.route("/", rootSub);

    for (let i = 0; i < 3; i++) {
      expect(await (await app.fetch(new Request("http://localhost/api/42"))).text()).toBe("dyn:42");
      expect(await (await app.fetch(new Request("http://localhost/sub/hello"))).text()).toBe(
        "sub-hello",
      );
      expect(await (await app.fetch(new Request("http://localhost/root-only"))).text()).toBe(
        "root-only",
      );
    }
  });
});

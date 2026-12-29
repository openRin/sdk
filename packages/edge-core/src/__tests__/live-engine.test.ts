import { describe, expect, it } from "bun:test";
import {
  LiveEngineService,
  MAX_LIVE_BATCH_ITEMS,
  MAX_LIVE_QUERY_BYTES,
  serveLiveBootScript,
} from "../live/live-engine.ts";

describe("LiveEngineService (<cf-live>)", () => {
  it("serves boot script, sanitizes Mode A fragments, and handles disabled fragments gracefully", async () => {
    const live = new LiveEngineService();

    const disposeStats = live.fragment("gb:stats", {
      cacheable: true,
      maxAge: 20,
      render({ params }) {
        return `<span onclick="alert(1)">Count:${String(params.topic ?? "all")}</span><script>evil()</script>`;
      },
    });
    const disposeIsland = live.island("gb/form", "/_live/islands/gb-form.js");

    const bootRes = await live.handleRequest(new Request("https://example.com/_live/boot.js"));
    expect(bootRes?.status).toBe(200);
    expect(await bootRes?.text()).toContain("cf-live");
    expect(live.getIslandUrl("gb/form")).toBe("/_live/islands/gb-form.js");

    // Batch request with 1 active + 1 disabled fragment
    const batchRes = await live.handleRequest(
      new Request("https://example.com/_live/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: "/gb",
          items: [
            { id: "l0", name: "gb:stats", params: { topic: "news" } },
            { id: "l1", name: "unknown:slot" },
          ],
        }),
      }),
    );
    expect(batchRes?.status).toBe(200);
    const payload = (await batchRes?.json()) as {
      items: Array<{ id: string; status: string; html?: string }>;
    };
    expect(payload.items[0]?.status).toBe("ok");
    expect(payload.items[0]?.html).toContain("Count:news");
    expect(payload.items[0]?.html).not.toContain("<script>");
    expect(payload.items[0]?.html).not.toContain("<span");
    expect(payload.items[0]?.html).toContain("&lt;span");
    expect(payload.items[1]?.status).toBe("disabled");

    // Public cacheable GET /_live/f
    const encoded = btoa(JSON.stringify({ url: "/gb", items: [{ id: "l0", name: "gb:stats" }] }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const getRes = await live.handleRequest(
      new Request(`https://example.com/_live/f?b=${encoded}`),
    );
    expect(getRes?.headers.get("cache-control")).toBe("public, max-age=20, s-maxage=20");

    // Dispose cleans up fragments and islands
    disposeStats();
    disposeIsland();
    expect(live.listFragments().length).toBe(0);
    expect(live.getIslandUrl("gb/form")).toBeUndefined();
  });

  it("supports custom sanitizeHtml hook for Mode A fragments", async () => {
    const live = new LiveEngineService({
      sanitizeHtml: (raw) =>
        raw.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/\son\w+="[^"]*"/gi, ""),
    });
    live.fragment("gb:custom", {
      render: () => `<span onclick="alert(1)">Safe</span><script>evil()</script>`,
    });
    const res = await live.handleRequest(
      new Request("https://example.com/_live/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "/gb", items: [{ id: "l0", name: "gb:custom" }] }),
      }),
    );
    const payload = (await res?.json()) as {
      items: Array<{ id: string; status: string; html?: string }>;
    };
    expect(payload.items[0]?.html).toBe("<span>Safe</span>");
  });

  it("rejects oversized query parameters and excessive batch items on GET /_live/f with 400", async () => {
    const live = new LiveEngineService();
    const hugeQuery = "a".repeat(MAX_LIVE_QUERY_BYTES + 1);
    const hugeRes = await live.handleRequest(
      new Request(`https://example.com/_live/f?b=${hugeQuery}`),
    );
    expect(hugeRes?.status).toBe(400);

    const tooManyItems = Array.from({ length: MAX_LIVE_BATCH_ITEMS + 1 }, (_, i) => ({
      id: `i${i}`,
      name: "gb:stats",
    }));
    const encoded = btoa(JSON.stringify({ url: "/", items: tooManyItems }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const batchRes = await live.handleRequest(
      new Request(`https://example.com/_live/f?b=${encoded}`),
    );
    expect(batchRes?.status).toBe(400);
  });

  it("matches serveLiveBootScript() response status, headers, and body", async () => {
    const live = new LiveEngineService();
    const directRes = serveLiveBootScript();
    const routeRes = await live.handleRequest(new Request("https://example.com/_live/boot.js"));
    expect(routeRes?.status).toBe(directRes.status);
    expect(routeRes?.headers.get("content-type")).toBe(directRes.headers.get("content-type"));
    expect(routeRes?.headers.get("cache-control")).toBe(directRes.headers.get("cache-control"));
    expect(await routeRes?.text()).toBe(await directRes.text());
  });

  it("enforces body limit, payload schema, and batch count on POST /_live/batch", async () => {
    const live = new LiveEngineService();
    live.fragment("gb:stats", { cacheable: true, maxAge: 30, render: () => "ok" });

    // Oversized via Content-Length header
    const clOversized = await live.handleRequest(
      new Request("https://example.com/_live/batch", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(MAX_LIVE_QUERY_BYTES + 1),
        },
        body: JSON.stringify({ url: "/", items: [] }),
      }),
    );
    expect(clOversized?.status).toBe(413);

    // Oversized streamed body without Content-Length header
    const chunk = new TextEncoder().encode("x".repeat(MAX_LIVE_QUERY_BYTES + 64));
    const streamBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk.slice(0, 1024));
        controller.enqueue(chunk.slice(1024));
        controller.close();
      },
    });
    const streamOversized = await live.handleRequest(
      new Request("https://example.com/_live/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: streamBody,
      }),
    );
    expect(streamOversized?.status).toBe(413);

    // Invalid JSON
    const badJson = await live.handleRequest(
      new Request("https://example.com/_live/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-json",
      }),
    );
    expect(badJson?.status).toBe(400);

    // Non-object / null / array / primitive / missing url / non-array items
    for (const payload of [
      null,
      [],
      "str",
      42,
      { items: [] },
      { url: 123, items: [] },
      { url: "/", items: "not-array" },
    ]) {
      const res = await live.handleRequest(
        new Request("https://example.com/_live/batch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        }),
      );
      expect(res?.status).toBe(400);
    }

    // Too many items rejected with 400 (no silent truncation)
    const tooMany = Array.from({ length: MAX_LIVE_BATCH_ITEMS + 1 }, (_, i) => ({
      id: `i${i}`,
      name: "gb:stats",
    }));
    const tooManyRes = await live.handleRequest(
      new Request("https://example.com/_live/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "/", items: tooMany }),
      }),
    );
    expect(tooManyRes?.status).toBe(400);
  });

  it("handles null and malformed elements inside items without throwing", async () => {
    const live = new LiveEngineService();
    live.fragment("gb:stats", { cacheable: true, maxAge: 30, render: () => "ok" });

    const mixedItems = [null, 42, [], { id: "bad", name: 123 }, { id: "ok", name: "gb:stats" }];
    const postRes = await live.handleRequest(
      new Request("https://example.com/_live/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "/gb", items: mixedItems }),
      }),
    );
    expect(postRes?.status).toBe(200);
    const postJson = (await postRes?.json()) as {
      items: Array<{ id: string; status: string; html?: string; maxAge?: number }>;
    };
    expect(postJson.items).toEqual([
      { id: "", status: "error" },
      { id: "", status: "error" },
      { id: "", status: "error" },
      { id: "bad", status: "error" },
      { id: "ok", status: "ok", html: "ok", maxAge: 30 },
    ]);

    const encoded = btoa(JSON.stringify({ url: "/gb", items: [null] }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const getRes = await live.handleRequest(
      new Request(`https://example.com/_live/f?b=${encoded}`),
    );
    expect(getRes?.status).toBe(200);
    expect(getRes?.headers.get("cache-control")).toBe("private, no-store");
    const getJson = (await getRes?.json()) as {
      items: Array<{ id: string; status: string }>;
    };
    expect(getJson.items).toEqual([{ id: "", status: "error" }]);
  });
});

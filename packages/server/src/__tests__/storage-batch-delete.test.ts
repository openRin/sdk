import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import type { RinEnv } from "../env.ts";
import type { StoredStorageConfig } from "../infra/settings-store.ts";
import { deleteStorageObjectsBatch } from "../storage/list.ts";

const originalFetch = globalThis.fetch;

const s3Cfg: StoredStorageConfig = {
  s3Endpoint: "https://s3.example.test",
  s3Region: "auto",
  s3Bucket: "media-bucket",
  s3AccessKeyId: "AKIAEXAMPLE",
  s3SecretAccessKey: "secret-example-key",
  s3AccessHost: "https://cdn.example.test",
  s3Folder: "uploads",
  s3ForcePathStyle: true,
};

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("deleteStorageObjectsBatch (S3 DeleteObjects)", () => {
  it("batches 200 keys into a single signed POST /?delete request with Content-MD5 and SHA-256", async () => {
    const requests: Array<{ url: string; method: string; headers: Headers; body: string }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      const bodyBytes = init?.body ? new Uint8Array(init.body as ArrayBuffer) : new Uint8Array();
      requests.push({
        url,
        method: init?.method ?? "GET",
        headers,
        body: new TextDecoder().decode(bodyBytes),
      });
      return new Response("<DeleteResult></DeleteResult>", { status: 200 });
    }) as typeof fetch;

    const keys = Array.from({ length: 200 }, (_, i) => `uploads/file-${i + 1}&a<b.png`);
    await deleteStorageObjectsBatch({} as RinEnv, s3Cfg, keys, "s3");

    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.method).toBe("POST");
    expect(req.url).toBe("https://s3.example.test/media-bucket?delete=");
    expect(req.headers.get("Content-Type")).toBe("application/xml");

    const expectedMd5 = createHash("md5").update(req.body).digest("base64");
    const expectedSha = createHash("sha256").update(req.body).digest("hex");
    expect(req.headers.get("Content-MD5")).toBe(expectedMd5);
    expect(req.headers.get("x-amz-content-sha256")).toBe(expectedSha);
    expect(req.headers.get("Authorization")).toContain("content-md5");
    expect(req.body).toContain("<Quiet>true</Quiet>");
    expect(req.body).toContain("<Key>uploads/file-1&amp;a&lt;b.png</Key>");
  });

  it("splits >1000 keys across multiple DeleteObjects requests", async () => {
    let postCount = 0;
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") postCount += 1;
      return new Response("<DeleteResult></DeleteResult>", { status: 200 });
    }) as typeof fetch;

    const keys = Array.from({ length: 1050 }, (_, i) => `uploads/k-${i}.jpg`);
    await deleteStorageObjectsBatch({} as RinEnv, s3Cfg, keys, "s3");
    expect(postCount).toBe(2);
  });

  it("falls back to single DELETE requests when provider returns 405/501", async () => {
    const methods: string[] = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      methods.push(method);
      if (method === "POST") {
        return new Response("Not Implemented", { status: 501 });
      }
      return new Response(null, { status: 204 });
    }) as typeof fetch;

    await deleteStorageObjectsBatch({} as RinEnv, s3Cfg, ["a.png", "b.png", "c.png"], "s3");
    expect(methods).toEqual(["POST", "DELETE", "DELETE", "DELETE"]);
  });
});

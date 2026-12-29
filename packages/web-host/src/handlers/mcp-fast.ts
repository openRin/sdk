import { Buffer } from "node:buffer";
import type { Role, UserStatus } from "@openrin/contracts";
import { getReadSession } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { getAuthCacheEpoch, onAuthCacheInvalidated } from "@openrin/server/auth";
import { isD1ReadOnlyOrQuotaError } from "@openrin/server/errors";
import { getWorkerAppConfig } from "../runtime-config.ts";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
const MAX_MCP_BATCH_SIZE = 20;
export const MAX_MCP_REQUEST_BYTES = 1024 * 1024;
const PAT_LAST_USED_THROTTLE_MS = 60_000;
const MAX_PAT_LAST_USED_ENTRIES = 256;
const MCP_AUTH_CACHE_TTL_MS = 15_000;
const MAX_MCP_AUTH_CACHE_ENTRIES = 256;
const patLastUsedByDb = new WeakMap<D1Database, Map<number, number>>();
let mcpAuthCacheByDb = new WeakMap<D1Database, Map<string, CachedMcpAuthEntry>>();
const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface CachedMcpAuthEntry {
  readonly tokenId: number;
  readonly expiresAt: string | null;
  readonly role: Role;
  readonly status: UserStatus;
  readonly mcpDisabled: boolean;
  readonly cachedUntil: number;
  readonly epoch: number;
}

export function invalidateMcpFastAuthCache(d1?: D1Database): void {
  if (!d1) {
    mcpAuthCacheByDb = new WeakMap();
    return;
  }
  mcpAuthCacheByDb.delete(d1);
}

onAuthCacheInvalidated(invalidateMcpFastAuthCache);

function getCachedMcpAuth(
  d1: D1Database,
  tokenHash: string,
  nowMs: number,
): CachedMcpAuthEntry | null {
  const map = mcpAuthCacheByDb.get(d1);
  if (!map) return null;
  const entry = map.get(tokenHash);
  if (!entry) return null;
  if (entry.epoch !== getAuthCacheEpoch(d1) || entry.cachedUntil <= nowMs) {
    map.delete(tokenHash);
    return null;
  }
  return entry;
}

function setCachedMcpAuth(
  d1: D1Database,
  tokenHash: string,
  entry: CachedMcpAuthEntry,
  nowMs: number,
): void {
  if (entry.epoch !== getAuthCacheEpoch(d1)) {
    return;
  }
  let map = mcpAuthCacheByDb.get(d1);
  if (!map) {
    map = new Map();
    mcpAuthCacheByDb.set(d1, map);
  }
  if (map.has(tokenHash)) {
    map.delete(tokenHash);
  } else if (map.size >= MAX_MCP_AUTH_CACHE_ENTRIES) {
    for (const [k, v] of map) {
      if (v.cachedUntil <= nowMs) {
        map.delete(k);
      }
    }
    while (map.size >= MAX_MCP_AUTH_CACHE_ENTRIES) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }
  map.set(tokenHash, entry);
}

export const DEFAULT_MCP_PLUGIN_ID = "mcp";
export const DEFAULT_MCP_ROUTE_PATH = "/mcp";

export interface McpFastOptions {
  readonly pluginId?: string;
  readonly routePath?: string;
}

function isPluginForcedEnabled(raw: string | undefined, pluginId: string): boolean {
  if (!raw) return false;
  for (const id of raw.split(/[,;\s]+/)) {
    if (id.trim() === pluginId) return true;
  }
  return false;
}

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
}

interface PatFastRow {
  token_id: number;
  expires_at: string | null;
  role: Role;
  status: UserStatus;
}

async function sha256HexFast(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return Buffer.from(digest).toString("hex");
}

export function shouldTouchPat(d1: D1Database, tokenId: number, nowMs: number): boolean {
  let map = patLastUsedByDb.get(d1);
  if (!map) {
    map = new Map();
    patLastUsedByDb.set(d1, map);
  }
  const prev = map.get(tokenId);
  if (prev !== undefined) {
    if (nowMs - prev < PAT_LAST_USED_THROTTLE_MS) return false;
    map.delete(tokenId);
  }
  if (map.size >= MAX_PAT_LAST_USED_ENTRIES) {
    for (const [id, touchedAt] of map) {
      if (nowMs - touchedAt >= PAT_LAST_USED_THROTTLE_MS) {
        map.delete(id);
      }
    }
    while (map.size >= MAX_PAT_LAST_USED_ENTRIES) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }
  map.set(tokenId, nowMs);
  return true;
}

function isFastPathMessage(item: unknown): item is JsonRpcRequest {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const msg = item as JsonRpcRequest;
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return false;
  if (msg.id === undefined) return true;
  return msg.method === "initialize" || msg.method === "ping";
}

function processFastMessage(msg: JsonRpcRequest): JsonRpcResponse | null {
  if (msg.id === undefined) return null;
  const rpcId = msg.id as string | number | null;
  const params = msg.params && typeof msg.params === "object" ? msg.params : {};

  if (msg.method === "initialize") {
    const requestedVersion =
      typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(
      requestedVersion as (typeof SUPPORTED_PROTOCOL_VERSIONS)[number],
    )
      ? requestedVersion
      : DEFAULT_PROTOCOL_VERSION;
    return {
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "rin-mcp", version: "1.0.0" },
      },
    };
  }

  return { jsonrpc: "2.0", id: rpcId, result: {} };
}

function jsonRes(data: unknown, status: number, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      ...headers,
    },
  });
}

function payloadTooLargeRes(): Response {
  return jsonRes(
    { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request body too large" } },
    413,
  );
}

async function readRequestTextWithLimit(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await request.body?.cancel("Payload too large").catch(() => {});
      return null;
    }
  }
  if (!request.body) {
    return "";
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("Payload too large").catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return decoder.decode(merged);
}

async function fallbackToApi(
  request: Request,
  bodyText: string,
  env: RinEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  const { handleApiRequest } = await import("./api.ts");
  const cloned = new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: bodyText,
  });
  return handleApiRequest(cloned, env, ctx);
}

export function createMcpFastHandler(options: McpFastOptions = {}) {
  return (request: Request, env: RinEnv, ctx?: ExecutionContext): Promise<Response> =>
    handleMcpFastRequest(request, env, ctx, options);
}

export async function handleMcpFastRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
  options: McpFastOptions = {},
): Promise<Response> {
  const pluginId = options.pluginId ?? DEFAULT_MCP_PLUGIN_ID;
  const routePath = options.routePath ?? DEFAULT_MCP_ROUTE_PATH;
  const authHeader = request.headers.get("Authorization");
  if (!authHeader) {
    if (request.headers.get("cookie")?.includes("rin_session=")) {
      const bodyText = await readRequestTextWithLimit(request, MAX_MCP_REQUEST_BYTES);
      if (bodyText === null) return payloadTooLargeRes();
      return fallbackToApi(request, bodyText, env, ctx);
    }
    return jsonRes({ error: { code: "UNAUTHORIZED", message: "Authentication required" } }, 401, {
      "WWW-Authenticate": "Bearer",
    });
  }
  if (!authHeader.startsWith("Bearer rin_pat_")) {
    const bodyText = await readRequestTextWithLimit(request, MAX_MCP_REQUEST_BYTES);
    if (bodyText === null) return payloadTooLargeRes();
    return fallbackToApi(request, bodyText, env, ctx);
  }

  const bodyText = await readRequestTextWithLimit(request, MAX_MCP_REQUEST_BYTES);
  if (bodyText === null) return payloadTooLargeRes();
  let payload: unknown;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    return jsonRes(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      400,
    );
  }

  const batchItems = Array.isArray(payload) ? (payload as unknown[]) : null;
  if (batchItems && batchItems.length > MAX_MCP_BATCH_SIZE) {
    return jsonRes(
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } },
      400,
    );
  }
  const canFastHandle = batchItems
    ? batchItems.length > 0 && batchItems.every(isFastPathMessage)
    : isFastPathMessage(payload);
  if (!canFastHandle) {
    return fallbackToApi(request, bodyText, env, ctx);
  }

  const token = authHeader.slice(7).trim();
  const tokenHash = await sha256HexFast(token);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const forcedMcp = isPluginForcedEnabled(env.RIN_FORCE_PLUGINS, pluginId);

  let tokenId: number;
  let mcpDisabled: boolean;

  const cacheKey = pluginId === DEFAULT_MCP_PLUGIN_ID ? tokenHash : `${pluginId}:${tokenHash}`;
  const cached = getCachedMcpAuth(env.DB, cacheKey, nowMs);
  if (cached) {
    if (cached.status !== "active" || (cached.expiresAt && cached.expiresAt <= nowIso)) {
      mcpAuthCacheByDb.get(env.DB)?.delete(cacheKey);
      return jsonRes({ error: { code: "UNAUTHORIZED", message: "Authentication required" } }, 401, {
        "WWW-Authenticate": "Bearer",
      });
    }
    tokenId = cached.tokenId;
    mcpDisabled = cached.mcpDisabled;
  } else {
    const authEpoch = getAuthCacheEpoch(env.DB);
    const session = getReadSession(env.DB);
    const [patRes, modRes] = await session.batch([
      session
        .prepare(
          "SELECT t.id AS token_id, t.expires_at, u.role, u.status " +
            "FROM api_tokens t INNER JOIN users u ON t.user_id = u.id WHERE t.token_hash = ? LIMIT 1",
        )
        .bind(tokenHash),
      session
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind("modules.states"),
    ]);

    const hit = (patRes?.results?.[0] as PatFastRow | undefined) ?? null;
    if (hit?.status !== "active" || (hit.expires_at && hit.expires_at <= nowIso)) {
      mcpAuthCacheByDb.get(env.DB)?.delete(cacheKey);
      return jsonRes({ error: { code: "UNAUTHORIZED", message: "Authentication required" } }, 401, {
        "WWW-Authenticate": "Bearer",
      });
    }

    const rawModules = (modRes?.results?.[0] as { value_json?: string } | undefined)?.value_json;
    const moduleStates: Record<string, boolean> = {};
    if (rawModules) {
      try {
        const parsed = JSON.parse(rawModules);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          Object.assign(moduleStates, parsed);
        }
      } catch {
        // Ignore malformed modules.states
      }
    }
    tokenId = hit.token_id;
    mcpDisabled = moduleStates[pluginId] === false;
    setCachedMcpAuth(
      env.DB,
      cacheKey,
      {
        tokenId,
        expiresAt: hit.expires_at,
        role: hit.role,
        status: hit.status,
        mcpDisabled,
        cachedUntil: nowMs + MCP_AUTH_CACHE_TTL_MS,
        epoch: authEpoch,
      },
      nowMs,
    );
  }

  const bundledMcpIds = new Set(
    getWorkerAppConfig().aotDispatch?.resolveRoutePluginIds(routePath) ?? [],
  );
  if (!bundledMcpIds.has(pluginId) || (mcpDisabled && !forcedMcp)) {
    return jsonRes({ error: { code: "NOT_FOUND", message: "API endpoint not found" } }, 404);
  }

  let degradedWriteQuota = false;
  if (shouldTouchPat(env.DB, tokenId, nowMs)) {
    await env.DB.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?")
      .bind(nowIso, tokenId)
      .run()
      .catch((err) => {
        if (isD1ReadOnlyOrQuotaError(err)) {
          degradedWriteQuota = true;
        } else {
          console.warn("[mcp-fast] Failed to update PAT last_used_at:", err);
        }
      });
  }
  const extraHeaders = degradedWriteQuota ? { "X-Rin-Degraded": "d1-write-quota" } : undefined;

  if (batchItems) {
    const responses: JsonRpcResponse[] = [];
    for (const item of batchItems as JsonRpcRequest[]) {
      const res = processFastMessage(item);
      if (res) responses.push(res);
    }
    if (responses.length === 0) return new Response(null, { status: 202, headers: extraHeaders });
    return jsonRes(responses, 200, extraHeaders);
  }

  const res = processFastMessage(payload as JsonRpcRequest);
  if (!res) return new Response(null, { status: 202, headers: extraHeaders });
  return jsonRes(res, 200, extraHeaders);
}

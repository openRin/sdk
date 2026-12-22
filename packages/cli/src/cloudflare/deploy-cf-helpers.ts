import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RemoteWorkerBinding } from "./cf-bindings.ts";

interface WranglerD1Entry {
  uuid?: string;
  id?: string;
  name?: string;
}

export interface ParsedRootWranglerConfig {
  name?: string;
  workers_dev?: boolean;
  vars?: Record<string, string>;
  triggers?: { crons?: string[] };
  queues?: {
    producers?: Array<{ binding?: string; queue?: string }>;
    consumers?: Array<{ queue?: string; max_batch_size?: number }>;
  };
  routes?: Array<{ pattern: string; custom_domain?: boolean; zone_name?: string }>;
  r2_buckets?: Array<{ binding?: string; bucket_name?: string }>;
  d1_databases?: Array<{
    binding?: string;
    database_name?: string;
    database_id?: string;
    migrations_dir?: string;
  }>;
  [key: string]: unknown;
}

export const PLACEHOLDER_D1_ID = "00000000-0000-0000-0000-000000000000";
export const VALID_D1_LOCATIONS = ["weur", "eeur", "apac", "oc", "wnam", "enam"] as const;
export type D1LocationHint = (typeof VALID_D1_LOCATIONS)[number];

const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");

export function stripAnsi(input: string): string {
  return input.replace(ANSI_RE, "");
}

export function runCapture(cmd: string[], cwd: string, extraEnv?: Record<string, string>): string {
  const proc = spawnSync(cmd[0]!, cmd.slice(1), {
    cwd,
    env: { ...process.env, ...extraEnv },
    encoding: "utf8",
  });
  const combined = `${proc.stdout ?? ""}${proc.stderr ?? ""}`;
  if (proc.stdout) process.stdout.write(proc.stdout);
  if (proc.stderr) process.stderr.write(proc.stderr);
  if (proc.status !== 0) {
    throw new Error(`Command failed (${proc.status}): ${cmd.join(" ")}`);
  }
  return combined;
}

export function runQuietCapture(
  cmd: string[],
  cwd: string,
): { status: number; stdout: string; stderr: string } {
  const proc = spawnSync(cmd[0]!, cmd.slice(1), {
    cwd,
    env: process.env,
    encoding: "utf8",
  });
  return {
    status: proc.status ?? 1,
    stdout: proc.stdout ?? "",
    stderr: proc.stderr ?? "",
  };
}

function findD1Uuid(listOutput: string, dbName: string): string | null {
  try {
    const clean = stripAnsi(listOutput).trim();
    const jsonStart = clean.indexOf("[");
    if (jsonStart < 0) return null;
    const parsed = JSON.parse(clean.slice(jsonStart)) as WranglerD1Entry[];
    const match = parsed.find((entry) => entry.name === dbName);
    return match?.uuid ?? match?.id ?? null;
  } catch {
    return null;
  }
}

function extractUuidFromCreateOutput(output: string): string | null {
  const clean = stripAnsi(output);
  const match = clean.match(
    /"?(?:database_id|uuid)"?\s*[:=]\s*"?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"?/i,
  );
  return match?.[1] ?? null;
}

export function resolveD1Location(
  env: Record<string, string | undefined> = process.env,
): D1LocationHint {
  const raw = env.D1_LOCATION?.trim() || env.DB_LOCATION?.trim();
  if (!raw) return "apac";
  const normalized = raw.toLowerCase();
  if ((VALID_D1_LOCATIONS as readonly string[]).includes(normalized)) {
    return normalized as D1LocationHint;
  }
  throw new Error(
    `Invalid D1_LOCATION "${raw}". Expected one of: ${VALID_D1_LOCATIONS.join(", ")}.`,
  );
}

export function resolveQueueName(
  parsedRoot: ParsedRootWranglerConfig,
  workerName: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return (
    env.QUEUE_NAME?.trim() ||
    parsedRoot.queues?.producers?.[0]?.queue?.trim() ||
    `${workerName}-tasks`
  );
}

export async function ensureD1Database(
  root: string,
  dbName: string,
  location: D1LocationHint,
): Promise<string> {
  const listRes = runQuietCapture(["bun", "x", "wrangler", "d1", "list", "--json"], root);
  if (listRes.status === 0) {
    const existing = findD1Uuid(listRes.stdout, dbName);
    if (existing) {
      console.log(`Found existing D1 database "${dbName}" (${existing}).`);
      return existing;
    }
  } else {
    console.warn(`wrangler d1 list returned status ${listRes.status}: ${listRes.stderr}`);
  }

  console.log(`Creating D1 database "${dbName}" in location "${location}"...`);
  const createOut = runCapture(
    ["bun", "x", "wrangler", "d1", "create", dbName, "--location", location],
    root,
  );
  const directUuid = extractUuidFromCreateOutput(createOut);
  if (directUuid) return directUuid;

  const retryList = runCapture(["bun", "x", "wrangler", "d1", "list", "--json"], root);
  const resolved = findD1Uuid(retryList, dbName);
  if (!resolved) {
    throw new Error(`Unable to resolve D1 database UUID for "${dbName}".`);
  }
  return resolved;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function extractDeployedUrl(wranglerOutput: string, workerName: string): string | null {
  const clean = stripAnsi(wranglerOutput);
  const preferred = clean.match(
    new RegExp(`https://${escapeRegExp(workerName)}\\.[a-z0-9-]+\\.workers\\.dev`, "i"),
  );
  if (preferred?.[0]) return preferred[0];
  const generic = clean.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/i);
  if (generic?.[0]) return generic[0];
  const lines = clean.split(/\r?\n/);
  let inTriggers = false;
  for (const line of lines) {
    if (/^Deployed\b.*\btriggers/i.test(line.trim())) {
      inTriggers = true;
      continue;
    }
    if (inTriggers) {
      const httpMatch = line.match(/https?:\/\/[^\s)]+/i);
      if (httpMatch?.[0]) {
        return httpMatch[0].replace(/\/\*$/, "").replace(/\/+$/, "");
      }
      const domainMatch = line.match(
        /^\s*([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:\s*\(custom domain\)|\s*\/\*|\s*$)/i,
      );
      if (domainMatch?.[1]) return `https://${domainMatch[1]}`;
    }
  }
  return null;
}

const MAX_CF_API_ERROR_BYTES = 4 * 1024;
const cfTextDecoder = new TextDecoder();

async function readErrorSnippet(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          chunks.push(value.subarray(0, Math.max(0, maxBytes - (total - value.byteLength))));
          total = maxBytes;
          break;
        }
        chunks.push(value);
      }
    }
  } catch {
    return "";
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return cfTextDecoder.decode(merged).slice(0, 200);
}

export async function ensureD1ReadReplication(dbId: string): Promise<void> {
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!token || !accountId) return;
  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${dbId}`,
      {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ read_replication: { mode: "auto" } }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (res.ok) {
      await res.body?.cancel().catch(() => {});
      console.log(`Enabled D1 global read replication (mode=auto) for "${dbId}".`);
    } else {
      const detail = await readErrorSnippet(res, MAX_CF_API_ERROR_BYTES);
      console.warn(`Skipped D1 read replication setup (HTTP ${res.status}): ${detail}`);
    }
  } catch (err) {
    console.warn("Skipped D1 read replication setup due to network error:", err);
  }
}

export function isD1PermissionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /(?:authentication error|code:\s*10000|unauthorized|forbidden|permission|status\s*40[13]|not authorized)/i.test(
    msg,
  );
}

/**
 * Parse `WORKER_CRONS`:
 * - `null`: unset or empty (use default wrangler triggers)
 * - `[]`: explicitly disabled (`off`, `none`, `false`)
 * - `string[]`: comma-separated cron expressions
 */
export function parseWorkerCronsEnv(rawWorkerCrons: string | undefined): string[] | null {
  const trimmed = (rawWorkerCrons ?? "").trim();
  if (!trimmed) return null;
  const lowered = trimmed.toLowerCase();
  if (lowered === "none" || lowered === "off" || lowered === "false") {
    return [];
  }
  const crons = trimmed
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return crons.length > 0 ? crons : null;
}

export function applyWorkerCronsEnv(
  distConfig: ParsedRootWranglerConfig,
  rawWorkerCrons: string | undefined,
): void {
  const parsed = parseWorkerCronsEnv(rawWorkerCrons);
  if (parsed === null) return;
  if (parsed.length === 0) {
    if (distConfig.triggers) {
      delete distConfig.triggers.crons;
      if (Object.keys(distConfig.triggers).length === 0) {
        delete distConfig.triggers;
      }
    }
    return;
  }
  distConfig.triggers = { ...(distConfig.triggers ?? {}), crons: parsed };
}

export function resolveDeployTargetNames(
  parsedRoot: ParsedRootWranglerConfig,
  env: Record<string, string | undefined> = process.env,
): { workerName: string; dbName: string } {
  const rootD1 = parsedRoot.d1_databases?.[0];
  return {
    workerName: env.WORKER_NAME?.trim() || parsedRoot.name?.trim() || "rin-next",
    dbName: env.DB_NAME?.trim() || rootD1?.database_name?.trim() || "rin-next",
  };
}

export function resolveD1DatabaseIdFromBindings(
  remoteBindings: readonly RemoteWorkerBinding[],
  bindingName = "DB",
): string | null {
  const match = remoteBindings.find((b) => b.type === "d1" && b.name === bindingName);
  const id = match?.id ?? match?.database_id;
  return typeof id === "string" && id.trim() ? id.trim() : null;
}

export function readPluginWorkerRoutes(root: string): string[] {
  const assetsPath = resolve(root, ".rin/generated/plugin-assets.json");
  if (!existsSync(assetsPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(assetsPath, "utf8")) as { workerRoutes?: unknown };
    if (!Array.isArray(parsed.workerRoutes)) return [];
    const out = new Set<string>();
    for (const item of parsed.workerRoutes) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (trimmed) out.add(trimmed);
    }
    return [...out];
  } catch {
    return [];
  }
}

export async function ensureQueue(root: string, queueName: string): Promise<void> {
  const listRes = runQuietCapture(["bun", "x", "wrangler", "queues", "list"], root);
  if (listRes.status === 0 && listRes.stdout.includes(queueName)) {
    console.log(`Found existing Queue "${queueName}".`);
    return;
  }
  console.log(`Creating Cloudflare Queue "${queueName}"...`);
  const createRes = runQuietCapture(["bun", "x", "wrangler", "queues", "create", queueName], root);
  if (createRes.status === 0) {
    if (createRes.stdout) process.stdout.write(createRes.stdout);
    return;
  }
  const combined = `${createRes.stdout}\n${createRes.stderr}`;
  if (/already exists|11009/i.test(combined)) {
    console.log(`Queue "${queueName}" already exists.`);
    return;
  }
  if (createRes.stderr) process.stderr.write(createRes.stderr);
  throw new Error(
    `Command failed (${createRes.status}): bun x wrangler queues create ${queueName}`,
  );
}

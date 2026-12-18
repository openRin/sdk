import { buildServiceDependencyGraph } from "./aot-dispatch-deps.ts";
import {
  type BoolTrieNode,
  createBoolNode,
  createRouteNode,
  emitMaskBranch,
  hasMixedNode,
  hasPrunableBranch,
  insertPublicRoute,
  insertRoute,
  maskLiteral,
  maskToIds,
  pushUnique,
  type RouteNode,
} from "./aot-dispatch-trie.ts";
import type { PluginCodegenEntry } from "./plugins-codegen.ts";

function emitPureNode(
  node: RouteNode,
  inheritedMask: bigint,
  depth: number,
  indent: string,
  sortedIds: readonly string[],
  constByKey: Map<string, string>,
  constDecls: string[],
  useBigInt: boolean,
): string[] {
  const current = inheritedMask | node.mask;
  const returnConst = (mask: bigint): string => {
    if (mask === 0n) return "EMPTY_PLUGIN_IDS";
    const key = mask.toString();
    let name = constByKey.get(key);
    if (!name) {
      name = `ROUTE_IDS_${constDecls.length}`;
      constByKey.set(key, name);
      constDecls.push(
        `const ${name}: readonly string[] = ${JSON.stringify(maskToIds(mask, sortedIds))};`,
      );
    }
    return name;
  };

  const activeStatic = [...node.static.entries()]
    .filter(([, child]) => hasPrunableBranch(child, current))
    .sort(([a], [b]) => a.localeCompare(b));
  const activeParam = node.param && hasPrunableBranch(node.param, current) ? node.param : null;

  if (activeStatic.length === 0 && !activeParam) {
    return [`${indent}return ${returnConst(current)};`];
  }

  if (activeStatic.length > 0 && activeParam) {
    const lines = [`${indent}let m = ${maskLiteral(current, useBigInt)};`];
    lines.push(...emitMaskBranch(node, current, depth, indent, useBigInt));
    lines.push(`${indent}return decodeMask(m);`);
    return lines;
  }

  const segVar = `s${depth}`;
  const posVar = `p${depth}`;
  const lines: string[] = [
    `${indent}const ${segVar} = nextSeg(path, p${depth - 1});`,
    `${indent}const ${posVar} = _nextPos;`,
  ];

  if (activeParam) {
    lines.push(`${indent}if (${segVar} === "") return ${returnConst(current)};`);
    lines.push(
      ...emitPureNode(
        activeParam,
        current,
        depth + 1,
        indent,
        sortedIds,
        constByKey,
        constDecls,
        useBigInt,
      ),
    );
    return lines;
  }

  lines.push(`${indent}switch (${segVar}) {`);
  for (const [seg, child] of activeStatic) {
    const childLines = emitPureNode(
      child,
      current,
      depth + 1,
      `${indent}      `,
      sortedIds,
      constByKey,
      constDecls,
      useBigInt,
    );
    if (childLines.length > 1) {
      lines.push(`${indent}  case ${JSON.stringify(seg)}: {`);
      lines.push(...childLines);
      lines.push(`${indent}  }`);
    } else {
      lines.push(`${indent}  case ${JSON.stringify(seg)}:`);
      lines.push(childLines[0]!.replace(`${indent}      `, `${indent}    `));
    }
  }
  lines.push(`${indent}  default:`);
  lines.push(`${indent}    return ${returnConst(current)};`);
  lines.push(`${indent}}`);
  return lines;
}

function emitBoolTrie(node: BoolTrieNode, depth: number, indent: string): string[] {
  if (node.prefix) return [`${indent}return true;`];
  const entries = [...node.children.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) {
    return node.exact
      ? [`${indent}return nextSeg(path, p${depth - 1}) === "";`]
      : [`${indent}return false;`];
  }
  const segVar = `s${depth}`;
  const posVar = `p${depth}`;
  const lines: string[] = [
    `${indent}const ${segVar} = nextSeg(path, p${depth - 1});`,
    `${indent}const ${posVar} = _nextPos;`,
  ];
  if (node.exact) {
    lines.push(`${indent}if (${segVar} === "") return true;`);
  }
  lines.push(`${indent}switch (${segVar}) {`);
  for (const [seg, child] of entries) {
    const childLines = emitBoolTrie(child, depth + 1, `${indent}    `);
    if (childLines.length === 1) {
      lines.push(`${indent}  case ${JSON.stringify(seg)}: ${childLines[0]!.trim()}`);
    } else {
      lines.push(`${indent}  case ${JSON.stringify(seg)}: {`);
      lines.push(...childLines);
      lines.push(`${indent}  }`);
    }
  }
  lines.push(`${indent}  default: return false;`);
  lines.push(`${indent}}`);
  return lines;
}

export function generateApiDispatchSource(pluginEntries: readonly PluginCodegenEntry[]): string {
  const sortedIds = [
    ...new Set(pluginEntries.filter((e) => e.serverImport).map((e) => e.manifest.id)),
  ].sort();
  const bitById = new Map(sortedIds.map((id, idx) => [id, 1n << BigInt(idx)]));
  const useBigInt = sortedIds.length > 30;

  const root = createRouteNode();
  const pubRoot = createBoolNode();
  for (const r of ["/v1/health", "/v1/site"]) insertPublicRoute(pubRoot, r, false);

  const eventSubscribers: Record<string, string[]> = {};
  const cronPluginIds: string[] = [];
  const queuePluginIds: string[] = [];
  const emailPluginIds: string[] = [];
  const alwaysActivePluginIds: string[] = [];

  const serviceDeps = buildServiceDependencyGraph(pluginEntries, bitById);

  for (const entry of pluginEntries) {
    if (!entry.serverImport) continue;
    const id = entry.manifest.id;
    const bit = serviceDeps.getClosureMask(id);
    const closureIds = serviceDeps.getClosureIds(id);
    const caps = entry.manifest.serverCapabilities;
    if (!caps) {
      root.mask |= bit;
      for (const cid of closureIds) {
        pushUnique(alwaysActivePluginIds, cid);
        pushUnique(cronPluginIds, cid);
        pushUnique(queuePluginIds, cid);
        pushUnique(emailPluginIds, cid);
      }
      continue;
    }

    for (const route of caps.routes ?? []) {
      insertRoute(root, route, bit);
    }
    for (const pub of caps.publicReadRoutes ?? []) {
      insertPublicRoute(pubRoot, pub, pub.endsWith("/*"));
    }
    for (const ev of caps.events ?? []) {
      if (ev === "*") {
        for (const cid of closureIds) pushUnique(alwaysActivePluginIds, cid);
        continue;
      }
      const subs = eventSubscribers[ev] ?? [];
      for (const cid of closureIds) pushUnique(subs, cid);
      eventSubscribers[ev] = subs;
    }
    for (const svc of caps.services ?? []) {
      if (svc === "mcp") {
        insertRoute(root, "/mcp", bit);
      } else if (svc === "resources") {
        insertRoute(root, "/v1/admin/resources", bit);
      } else if (svc === "notifier") {
        insertRoute(root, "/v1/admin/notifications", bit);
        for (const cid of closureIds) pushUnique(queuePluginIds, cid);
      } else if (svc === "auth") {
        insertRoute(root, "/v1/auth", bit);
      } else if (svc === "roles") {
        root.mask |= bit;
        for (const cid of closureIds) pushUnique(alwaysActivePluginIds, cid);
      } else if (svc === "cron") {
        for (const cid of closureIds) pushUnique(cronPluginIds, cid);
      } else if (svc === "email") {
        for (const cid of closureIds) pushUnique(emailPluginIds, cid);
      } else if (svc === "queue") {
        for (const cid of closureIds) pushUnique(queuePluginIds, cid);
      } else if (svc === "middleware" || svc === "markdown") {
        root.mask |= bit;
      }
    }
  }

  const constByKey = new Map<string, string>();
  const constDecls: string[] = [];
  const switchBody = emitPureNode(root, 0n, 1, "  ", sortedIds, constByKey, constDecls, useBigInt);
  const needsMaskDecoder = hasMixedNode(root);
  const maskKeyType = useBigInt ? "bigint" : "number";
  const decodeHelper = needsMaskDecoder
    ? `
const ALL_PLUGIN_IDS: readonly string[] = ${JSON.stringify(sortedIds)};
const MASK_CACHE = new Map<${maskKeyType}, readonly string[]>([[${useBigInt ? "0n" : "0"}, EMPTY_PLUGIN_IDS]]);

function decodeMask(mask: ${maskKeyType}): readonly string[] {
  let hit = MASK_CACHE.get(mask);
  if (hit) return hit;
  const out: string[] = [];
  for (let i = 0; i < ALL_PLUGIN_IDS.length; i++) {
    if ((mask & ${useBigInt ? "(1n << BigInt(i))" : "(1 << i)"}) !== ${useBigInt ? "0n" : "0"}) {
      out.push(ALL_PLUGIN_IDS[i]!);
    }
  }
  MASK_CACHE.set(mask, out);
  return out;
}
`
    : "";

  const pubBody = emitBoolTrie(pubRoot, 1, "  ");

  return `// Auto-generated by scripts/fetch-plugins.ts. Do not edit manually.
import type { AotPluginDispatch } from "@openrin/server";

const EMPTY_PLUGIN_IDS: readonly string[] = [];
${constDecls.join("\n")}
${decodeHelper}
let _nextPos = 0;

function nextSeg(path: string, from: number): string {
  const len = path.length;
  let i = from;
  while (i < len && path.charCodeAt(i) === 47) i++;
  if (i >= len) {
    _nextPos = len;
    return "";
  }
  const slash = path.indexOf("/", i);
  if (slash === -1) {
    _nextPos = len;
    return path.slice(i);
  }
  _nextPos = slash;
  return path.slice(i, slash);
}

function skipApiPrefix(path: string): number {
  if (nextSeg(path, 0) === "api") return _nextPos;
  return 0;
}

export function resolveRoutePluginIds(path: string): readonly string[] {
  const p0 = skipApiPrefix(path);
${switchBody.join("\n")}
}

export function isPublicReadPath(path: string): boolean {
  const p0 = skipApiPrefix(path);
${pubBody.join("\n")}
}

export const API_EVENT_SUBSCRIBERS: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(eventSubscribers)};
export const API_CRON_PLUGIN_IDS: readonly string[] = ${JSON.stringify(cronPluginIds)};
export const API_QUEUE_PLUGIN_IDS: readonly string[] = ${JSON.stringify(queuePluginIds)};
export const API_EMAIL_PLUGIN_IDS: readonly string[] = ${JSON.stringify(emailPluginIds)};
export const API_ALWAYS_ACTIVE_PLUGIN_IDS: readonly string[] = ${JSON.stringify(alwaysActivePluginIds)};

export const API_AOT_DISPATCH: AotPluginDispatch = {
  resolveRoutePluginIds,
  eventSubscribers: API_EVENT_SUBSCRIBERS,
  cronPluginIds: API_CRON_PLUGIN_IDS,
  queuePluginIds: API_QUEUE_PLUGIN_IDS,
  emailPluginIds: API_EMAIL_PLUGIN_IDS,
  alwaysActivePluginIds: API_ALWAYS_ACTIVE_PLUGIN_IDS,
  isPublicReadPath,
};
`;
}

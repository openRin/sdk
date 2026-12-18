export interface RouteNode {
  mask: bigint;
  static: Map<string, RouteNode>;
  param: RouteNode | null;
}

export interface BoolTrieNode {
  exact: boolean;
  prefix: boolean;
  children: Map<string, BoolTrieNode>;
}

export function createRouteNode(): RouteNode {
  return { mask: 0n, static: new Map(), param: null };
}

export function createBoolNode(): BoolTrieNode {
  return { exact: false, prefix: false, children: new Map() };
}

export function splitRouteSegments(route: string): string[] {
  const segs = route
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
  if (segs[0] === "api") {
    segs.shift();
  }
  while (segs.length > 0 && segs[segs.length - 1] === "*") {
    segs.pop();
  }
  return segs;
}

export function pushUnique(list: string[], id: string): void {
  if (!list.includes(id)) {
    list.push(id);
  }
}

export function insertRoute(root: RouteNode, route: string, bit: bigint): void {
  const segs = splitRouteSegments(route);
  let node = root;
  for (const seg of segs) {
    if (seg.startsWith(":")) {
      node.param ??= createRouteNode();
      node = node.param;
    } else {
      let next = node.static.get(seg);
      if (!next) {
        next = createRouteNode();
        node.static.set(seg, next);
      }
      node = next;
    }
  }
  node.mask |= bit;
}

export function insertPublicRoute(root: BoolTrieNode, route: string, isPrefix: boolean): void {
  const segs = splitRouteSegments(route);
  let node = root;
  for (const seg of segs) {
    let next = node.children.get(seg);
    if (!next) {
      next = createBoolNode();
      node.children.set(seg, next);
    }
    node = next;
  }
  if (isPrefix) {
    node.prefix = true;
  } else {
    node.exact = true;
  }
}

export function maskToIds(mask: bigint, sortedIds: readonly string[]): string[] {
  const ids: string[] = [];
  for (let i = 0; i < sortedIds.length; i++) {
    if ((mask & (1n << BigInt(i))) !== 0n) {
      ids.push(sortedIds[i]!);
    }
  }
  return ids;
}

export function maskLiteral(mask: bigint, useBigInt: boolean): string {
  return useBigInt ? `${mask}n` : String(mask);
}

export function hasPrunableBranch(node: RouteNode, inheritedMask: bigint): boolean {
  return (node.mask & ~inheritedMask) !== 0n || node.static.size > 0 || node.param !== null;
}

export function hasMixedNode(node: RouteNode, inheritedMask = 0n): boolean {
  const acc = inheritedMask | node.mask;
  const activeStatic = [...node.static.values()].filter((c) => hasPrunableBranch(c, acc));
  const hasParam = node.param !== null && hasPrunableBranch(node.param, acc);
  if (activeStatic.length > 0 && hasParam) return true;
  for (const child of activeStatic) {
    if (hasMixedNode(child, acc)) return true;
  }
  return hasParam && hasMixedNode(node.param!, acc);
}

export function emitMaskBranch(
  node: RouteNode,
  inheritedMask: bigint,
  depth: number,
  indent: string,
  useBigInt: boolean,
): string[] {
  const acc = inheritedMask | node.mask;
  const activeStatic = [...node.static.entries()]
    .filter(([, child]) => hasPrunableBranch(child, acc))
    .sort(([a], [b]) => a.localeCompare(b));
  const activeParam = node.param && hasPrunableBranch(node.param, acc) ? node.param : null;
  if (activeStatic.length === 0 && !activeParam) return [];

  const segVar = `s${depth}`;
  const posVar = `p${depth}`;
  const lines: string[] = [
    `${indent}const ${segVar} = nextSeg(path, p${depth - 1});`,
    `${indent}const ${posVar} = _nextPos;`,
  ];

  if (activeStatic.length > 0) {
    lines.push(`${indent}switch (${segVar}) {`);
    for (const [seg, child] of activeStatic) {
      const added = child.mask & ~acc;
      const childLines = emitMaskBranch(child, acc, depth + 1, `${indent}    `, useBigInt);
      if (added === 0n && childLines.length === 0) continue;
      lines.push(`${indent}  case ${JSON.stringify(seg)}: {`);
      if (added !== 0n) {
        lines.push(`${indent}    m |= ${maskLiteral(added, useBigInt)};`);
      }
      lines.push(...childLines);
      lines.push(`${indent}    break;`);
      lines.push(`${indent}  }`);
    }
    lines.push(`${indent}}`);
  }

  if (activeParam) {
    const added = activeParam.mask & ~acc;
    const paramLines = emitMaskBranch(activeParam, acc, depth + 1, `${indent}  `, useBigInt);
    if (added !== 0n || paramLines.length > 0) {
      lines.push(`${indent}if (${segVar} !== "") {`);
      if (added !== 0n) {
        lines.push(`${indent}  m |= ${maskLiteral(added, useBigInt)};`);
      }
      lines.push(...paramLines);
      lines.push(`${indent}}`);
    }
  }

  return lines;
}

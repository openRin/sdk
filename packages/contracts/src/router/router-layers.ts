import type { Router } from "../router.ts";
import type { EnvSpec, Handler, MiddlewareHandler, RouterContext } from "./router-context.ts";
import {
  classifyPattern,
  EMPTY_PARAMS,
  getFirstSegment,
  matchPattern,
  matchPrefix,
  type PatternKind,
  stripTrailingSlashes,
} from "./router-match.ts";

export function createMwLayer<E extends EnvSpec>(
  pathOrHandler: string | MiddlewareHandler<E>,
  handlers: MiddlewareHandler<E>[],
): MwLayer<E> {
  if (typeof pathOrHandler === "function") {
    return { kind: "mw", pattern: "*", patternKind: "all", handlers: [pathOrHandler, ...handlers] };
  }
  const { norm, kind } = classifyPattern(pathOrHandler);
  return { kind: "mw", pattern: norm, patternKind: kind, handlers };
}

export async function matchWarmRoute<E extends EnvSpec>(
  warm: WarmIndex<E>,
  path: string,
  method: string,
  c: RouterContext<E>,
  mwCount: number,
): Promise<{ resolved: ResolvedMatch<E> | null; mws: Handler<E>[] }> {
  const mws = mwCount > 0 ? collectWarmMws(warm, path) : [];
  const normPath =
    path.length > 1 && path.charCodeAt(path.length - 1) === 47 ? stripTrailingSlashes(path) : path;
  const staticHandlers =
    warm.staticRoutes.get(`${method}\0${normPath}`) ?? warm.anyStaticRoutes.get(normPath);
  if (staticHandlers) {
    return { resolved: { kind: "route", handlers: staticHandlers, params: EMPTY_PARAMS }, mws };
  }
  if (warm.fallbackLayers.length === 0) return { resolved: null, mws };
  if (warm.pureMountFallback && warm.rootMounts.length === 0) {
    const bucket = warm.mountsByFirstSeg.get(getFirstSegment(path));
    return { resolved: bucket ? await resolveLayerList(bucket, path, method, c) : null, mws };
  }
  return { resolved: await resolveLayerList(warm.fallbackLayers, path, method, c), mws };
}

export interface MwLayer<E extends EnvSpec> {
  kind: "mw";
  pattern: string;
  patternKind: PatternKind;
  handlers: Handler<E>[];
}

export interface RouteLayer<E extends EnvSpec> {
  kind: "route";
  method: string | null;
  methods: readonly string[] | null;
  pattern: string;
  patternKind: PatternKind;
  handlers: Handler<E>[];
}

export interface MountLayer<E extends EnvSpec> {
  kind: "mount";
  prefix: string;
  firstSeg?: string;
  sub?: Router<E>;
  loader?: () => Promise<Router<E>>;
  loaded?: Promise<Router<E>>;
}

export type Layer<E extends EnvSpec> = MwLayer<E> | RouteLayer<E> | MountLayer<E>;

export interface WarmIndex<E extends EnvSpec> {
  staticRoutes: Map<string, Handler<E>[]>;
  anyStaticRoutes: Map<string, Handler<E>[]>;
  fallbackLayers: Layer<E>[];
  mountsByFirstSeg: Map<string, MountLayer<E>[]>;
  rootMounts: MountLayer<E>[];
  pureMountFallback: boolean;
  mws: MwLayer<E>[];
}

export type ResolvedMatch<E extends EnvSpec> =
  | {
      kind: "route";
      handlers: Handler<E>[];
      params: Record<string, string>;
      mws?: Handler<E>[];
    }
  | {
      kind: "mount";
      sub: Router<E>;
      subPath: string;
      childMatch: ResolvedMatch<E>;
      mws?: Handler<E>[];
    };

export function matchesMethod<E extends EnvSpec>(layer: RouteLayer<E>, method: string): boolean {
  if (layer.method !== null) {
    return (
      layer.method === "*" ||
      layer.method === method ||
      (method === "HEAD" && layer.method === "GET")
    );
  }
  const list = layer.methods!;
  for (let i = 0; i < list.length; i++) {
    const m = list[i]!;
    if (m === method || (method === "HEAD" && m === "GET")) return true;
  }
  return false;
}

function methodsOverlap<E extends EnvSpec>(a: RouteLayer<E>, b: RouteLayer<E>): boolean {
  if (a.method === "*" || b.method === "*") return true;
  if (b.method !== null) {
    return matchesMethod(a, b.method) || (b.method === "GET" && matchesMethod(a, "HEAD"));
  }
  const list = b.methods!;
  for (let i = 0; i < list.length; i++) {
    const m = list[i]!;
    if (matchesMethod(a, m) || (m === "GET" && matchesMethod(a, "HEAD"))) return true;
  }
  return false;
}

function setStaticRoute<E extends EnvSpec>(
  map: Map<string, Handler<E>[]>,
  method: string,
  pattern: string,
  handlers: Handler<E>[],
): void {
  const key = `${method}\0${pattern}`;
  if (!map.has(key)) map.set(key, handlers);
  if (method === "GET") {
    const headKey = `HEAD\0${pattern}`;
    if (!map.has(headKey)) map.set(headKey, handlers);
  }
}

export function buildWarmIndexForLayers<E extends EnvSpec>(
  layers: readonly Layer<E>[],
): WarmIndex<E> {
  const staticRoutes = new Map<string, Handler<E>[]>();
  const anyStaticRoutes = new Map<string, Handler<E>[]>();
  const fallbackLayers: Layer<E>[] = [];
  const mountsByFirstSeg = new Map<string, MountLayer<E>[]>();
  const rootMounts: MountLayer<E>[] = [];
  let pureMountFallback = true;
  const mws: MwLayer<E>[] = [];
  const earlierDynamicRoutes: RouteLayer<E>[] = [];
  const earlierMountPrefixes: string[] = [];
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    if (layer.kind === "mw") {
      mws.push(layer);
      continue;
    }
    if (layer.kind === "mount") {
      const firstSeg = getFirstSegment(layer.prefix);
      layer.firstSeg = firstSeg;
      if (firstSeg === "") rootMounts.push(layer);
      else {
        const list = mountsByFirstSeg.get(firstSeg);
        if (list) list.push(layer);
        else mountsByFirstSeg.set(firstSeg, [layer]);
      }
      earlierMountPrefixes.push(layer.prefix);
      fallbackLayers.push(layer);
      continue;
    }

    let shadowed = layer.patternKind !== "static" || layer.handlers.length === 0;
    if (!shadowed) {
      for (let m = 0; m < earlierMountPrefixes.length; m++) {
        if (matchPrefix(layer.pattern, earlierMountPrefixes[m]!) !== null) {
          shadowed = true;
          break;
        }
      }
    }
    if (!shadowed) {
      for (let d = 0; d < earlierDynamicRoutes.length; d++) {
        const dyn = earlierDynamicRoutes[d]!;
        if (
          methodsOverlap(dyn, layer) &&
          matchPattern(dyn.pattern, dyn.patternKind, layer.pattern) !== null
        ) {
          shadowed = true;
          break;
        }
      }
    }

    if (!shadowed) {
      if (layer.method === "*") {
        if (!anyStaticRoutes.has(layer.pattern)) anyStaticRoutes.set(layer.pattern, layer.handlers);
      } else if (!anyStaticRoutes.has(layer.pattern)) {
        if (layer.method !== null) {
          setStaticRoute(staticRoutes, layer.method, layer.pattern, layer.handlers);
        } else {
          for (const m of layer.methods!) {
            setStaticRoute(staticRoutes, m, layer.pattern, layer.handlers);
          }
        }
      }
    } else {
      if (layer.patternKind !== "static") earlierDynamicRoutes.push(layer);
      pureMountFallback = false;
      fallbackLayers.push(layer);
    }
  }

  return {
    staticRoutes,
    anyStaticRoutes,
    fallbackLayers,
    mountsByFirstSeg,
    rootMounts,
    pureMountFallback,
    mws,
  };
}

export function collectWarmMws<E extends EnvSpec>(warm: WarmIndex<E>, path: string): Handler<E>[] {
  const out: Handler<E>[] = [];
  for (let i = 0; i < warm.mws.length; i++) {
    const mw = warm.mws[i]!;
    if (mw.patternKind === "all" || matchPattern(mw.pattern, mw.patternKind, path) !== null) {
      for (let j = 0; j < mw.handlers.length; j++) out.push(mw.handlers[j]!);
    }
  }
  return out;
}

export async function resolveLayerList<E extends EnvSpec>(
  layers: readonly Layer<E>[],
  path: string,
  method: string,
  c: RouterContext<E>,
  collectMws?: Handler<E>[],
): Promise<ResolvedMatch<E> | null> {
  let resolved: ResolvedMatch<E> | null = null;
  let pathFirstSeg: string | undefined;
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    if (layer.kind === "mw") {
      if (collectMws && matchPattern(layer.pattern, layer.patternKind, path) !== null) {
        for (let j = 0; j < layer.handlers.length; j++) collectMws.push(layer.handlers[j]!);
      }
      continue;
    }
    if (resolved !== null) continue;
    if (layer.kind === "route") {
      if (layer.handlers.length > 0 && matchesMethod(layer, method)) {
        const params = matchPattern(layer.pattern, layer.patternKind, path);
        if (params !== null) {
          resolved = { kind: "route", handlers: layer.handlers, params };
          if (!collectMws) return resolved;
        }
      }
    } else if (layer.kind === "mount") {
      const mountSeg = layer.firstSeg ?? getFirstSegment(layer.prefix);
      if (mountSeg !== "") {
        pathFirstSeg ??= getFirstSegment(path);
        if (mountSeg !== pathFirstSeg) continue;
      }
      const subPath = matchPrefix(path, layer.prefix);
      if (subPath !== null) {
        if (!layer.sub && layer.loader) {
          layer.loaded ??= layer.loader().catch((err) => {
            layer.loaded = undefined;
            throw err;
          });
          layer.sub = await layer.loaded;
        }
        if (layer.sub) {
          const childMatch = await layer.sub._resolve(subPath, method, c);
          if (childMatch) {
            resolved = { kind: "mount", sub: layer.sub, subPath, childMatch };
            if (!collectMws) return resolved;
          }
        }
      }
    }
  }
  return resolved;
}

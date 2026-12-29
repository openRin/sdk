import type { RinD1Database, RinD1PreparedStatement, RinD1Result } from "@openrin/contracts";
import type { Disposer, PluginDefinition } from "./types.ts";

export type SsrSlotName =
  | "head:extra"
  | "header:actions"
  | "page:banner"
  | "page:before-main"
  | "page:sidebar-left"
  | "page:sidebar-right"
  | "page:after-main"
  | "footer:extra"
  | "body:end"
  | (string & {});

export interface SsrIslandCall {
  readonly name: string;
  readonly props: Record<string, unknown>;
  readonly hydrate?: "load" | "idle" | "visible";
  readonly fallback?: unknown;
}

export type SsrRenderIslandFn = (options: SsrIslandCall) => unknown;

export interface SsrSlotContext {
  readonly mode: string;
  readonly url: URL;
  readonly site: Record<string, unknown>;
  readonly model: Record<string, unknown>;
  readonly renderIsland: SsrRenderIslandFn;
  readonly config: Record<string, unknown>;
}

export interface SsrSlotContribution {
  readonly node?: unknown;
  readonly needsEnhancer?: boolean;
}

export type SsrSlotProvider = (
  ctx: SsrSlotContext,
) => SsrSlotContribution | unknown | null | undefined;

export interface SsrNavItemInput {
  readonly id?: string;
  readonly label: string;
  readonly path: string;
  readonly labelKey?: string;
  readonly order?: number;
  readonly activePatterns?: readonly RegExp[];
  readonly external?: boolean;
}

export type SsrNavItemProvider = (
  site: Record<string, unknown>,
) => SsrNavItemInput | null | undefined;

export const PROSE_EMBEDS_EXTRAS_KEY = "__rin_prose_embeds__";

export interface SsrProseEmbedRef {
  readonly type: string;
  readonly key: string;
}

export interface SsrLoadedProseEmbeds {
  readonly refs: readonly SsrProseEmbedRef[];
  readonly dataByType: Readonly<Record<string, unknown>>;
  readonly keysByType: Readonly<Record<string, readonly string[]>>;
}

export interface SsrProseEmbedLoadContext {
  readonly db: RinD1Database;
  readonly keys: readonly string[];
  readonly entry?: Record<string, unknown>;
  readonly locale: string;
}

export interface SsrProseEmbedRenderContext {
  readonly key: string;
  readonly data: unknown;
  readonly site: Record<string, unknown>;
  readonly model: Record<string, unknown>;
  readonly renderIsland: SsrRenderIslandFn;
}

export interface SsrProseEmbedProvider {
  loadBatch?(ctx: SsrProseEmbedLoadContext): Promise<unknown> | unknown;
  render(ctx: SsrProseEmbedRenderContext): unknown;
}

export interface SsrExecutionContext {
  passThroughOnException?(): void;
}

export interface SsrPageMatchContext {
  readonly path: string;
  readonly url: URL;
  readonly db: RinD1Database;
  readonly site: Record<string, unknown>;
  readonly preloadedSite: Record<string, unknown> | undefined;
  readonly siteHint?: Record<string, unknown>;
  readonly locale?: string;
  readonly execCtx?: SsrExecutionContext;
  readonly getBatchContributors?: (kind: SsrPageBatchKind) => unknown[];
  readonly loadProseEmbeds?: (
    html: string,
    options?: { readonly entry?: Record<string, unknown>; readonly locale?: string },
  ) => Promise<SsrLoadedProseEmbeds | null>;
}

export interface SsrPageRawResponse {
  readonly body: string;
  readonly contentType: string;
  readonly status?: number;
  readonly cacheControl?: string;
  readonly headers?: Record<string, string>;
}

export interface SsrPageLoadResult<TData = unknown> {
  readonly data: TData;
  readonly site?: Record<string, unknown>;
  readonly status?: number;
  readonly cacheControl?: string;
  readonly slotModel?: Record<string, unknown>;
  readonly rawResponse?: SsrPageRawResponse;
}

export interface SsrPageRenderContext<TData = unknown> {
  readonly data: TData;
  readonly theme: Record<string, unknown>;
  readonly site: Record<string, unknown>;
  readonly render: Record<string, unknown>;
  readonly slots: Record<string, unknown>;
  readonly renderIsland: SsrRenderIslandFn;
  readonly url: URL;
  readonly renderProseEmbeds?: (
    html: string,
    loaded: SsrLoadedProseEmbeds | null | undefined,
    model?: Record<string, unknown>,
  ) => string;
}

export interface SsrMirrorPathsContext {
  readonly db: RinD1Database;
  readonly site: Record<string, unknown>;
  readonly locales: readonly string[];
  readonly defaultLocale: string;
}

export interface SsrPageDefinition<TData = unknown> {
  readonly id: string;
  readonly pluginId?: string;
  readonly priority?: number;
  readonly mode?: string;
  readonly slots?: readonly SsrSlotName[];
  readonly themeOverrideKey?: string;
  readonly match: (path: string) => Record<string, string> | null;
  readonly load: (
    ctx: SsrPageMatchContext,
    params: Record<string, string>,
  ) => Promise<SsrPageLoadResult<TData> | null>;
  readonly render: (ctx: SsrPageRenderContext<TData>) => unknown;
  readonly prepare?: (
    data: TData,
    site: Record<string, unknown>,
    bodyEndNodes: unknown[],
  ) => boolean;
  readonly needsEnhancer?: (data: TData, site: Record<string, unknown>) => boolean;
  readonly mirrorPaths?: (
    ctx: SsrMirrorPathsContext,
  ) => readonly string[] | Promise<readonly string[]>;
}

export interface SsrLiveFragmentContext {
  readonly req: Request;
  readonly url: string;
  readonly params: Record<string, unknown>;
  readonly db?: RinD1Database;
  readonly env?: Record<string, unknown>;
}

export interface SsrLiveFragmentDefinition {
  readonly cacheable?: boolean;
  readonly maxAge?: number;
  readonly trustedHtml?: boolean;
  readonly validate?: (params: unknown) => Record<string, unknown> | null;
  render(ctx: SsrLiveFragmentContext): Promise<string> | string;
}

export interface SsrPageBatchContext {
  readonly db: RinD1Database;
  readonly params: Record<string, unknown>;
  readonly preloadedSite?: Record<string, unknown>;
}

export interface SsrPageBatchFilterPlan {
  readonly whereSql: string;
  readonly whereArgs: readonly (string | number)[];
  readonly rtt1Statements?: RinD1PreparedStatement[];
  readonly parseRtt1?: (results: RinD1Result[], state: Record<string, unknown>) => void;
}

export interface SsrPageBatchContribution {
  readonly filter?: SsrPageBatchFilterPlan | null;
  readonly statements?: RinD1PreparedStatement[];
  readonly parse?: (results: RinD1Result[], state: Record<string, unknown>) => void;
  readonly afterBatch?: (
    db: RinD1Database,
    ctx: { mediaUrls: readonly string[] },
    state: Record<string, unknown>,
  ) => Promise<void>;
}

export type SsrPageBatchKind = "entry" | "entries";

export type SsrPageBatchContributor = (
  ctx: SsrPageBatchContext,
) => SsrPageBatchContribution | null | undefined;

export interface SsrEnhancerPredicateContext {
  readonly mode: string;
  readonly model: Record<string, unknown>;
  readonly site: Record<string, unknown>;
}

export interface SsrRegistryService {
  addPage<TData = unknown>(def: SsrPageDefinition<TData>): Disposer;
  addSlot(slot: SsrSlotName, provider: SsrSlotProvider, options?: { order?: number }): Disposer;
  addNavItem(provider: SsrNavItemProvider, options?: { order?: number }): Disposer;
  addLiveFragment(name: string, def: SsrLiveFragmentDefinition): Disposer;
  registerEnhancerTrigger(predicate: (ctx: SsrEnhancerPredicateContext) => boolean): Disposer;
  extendPageBatch(kind: SsrPageBatchKind, contributor: SsrPageBatchContributor): Disposer;
  addProseEmbed(type: string, provider: SsrProseEmbedProvider): Disposer;
}

export interface SsrMediaService {
  fetchVariants(db: unknown, urls: Iterable<string | null | undefined>): Promise<unknown>;
  fetchBlurHashes?(db: unknown, urls: Iterable<string | null | undefined>): Promise<unknown>;
  fetchMediaMetadata?(db: unknown, urls: Iterable<string | null | undefined>): Promise<unknown>;
}

declare module "./types.ts" {
  interface Services {
    ssr: SsrRegistryService;
    ssrMedia: SsrMediaService;
  }
}

export interface SsrPluginDefinition<TConfig = Record<string, unknown>>
  extends PluginDefinition<TConfig> {
  readonly id: string;
}

export function defineSsrPlugin<TConfig = Record<string, unknown>>(
  def: SsrPluginDefinition<TConfig>,
): SsrPluginDefinition<TConfig> {
  return def;
}

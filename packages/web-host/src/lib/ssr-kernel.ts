import type { RinD1Database } from "@openrin/contracts/lite";
import { renderNode, type SsrNode } from "@openrin/jsx";
import { parseProseEmbedPlaceholders, replaceProseEmbedPlaceholders } from "@openrin/markdown/edge";
import { createKernel, type Kernel, PluginReconciler } from "@openrin/plugin-kernel";
import type {
  SsrEnhancerPredicateContext,
  SsrExecutionContext,
  SsrLiveFragmentDefinition,
  SsrLoadedProseEmbeds,
  SsrMirrorPathsContext,
  SsrNavItemInput,
  SsrPageBatchContributor,
  SsrPageBatchKind,
  SsrPageDefinition,
  SsrProseEmbedProvider,
  SsrRegistryService,
  SsrRenderIslandFn,
  SsrSlotContext,
  SsrSlotName,
} from "@openrin/plugin-kernel/ssr";
import type { ThemeSiteViewModel } from "@openrin/theme-sdk";
import { getWorkerAppConfig } from "../runtime-config.ts";
import {
  type FastBatchContributor,
  type MatchedSsrPage,
  type OrderedNavItem,
  type OrderedSlotItem,
  type RegisteredSsrPluginEntry,
  wrapBatchContributor,
} from "./ssr-kernel-types.ts";

export type {
  FastBatchContributor,
  MatchedSsrPage,
  RegisteredSsrPluginEntry,
} from "./ssr-kernel-types.ts";

const EMPTY_SLOT_RESULT: Readonly<{ nodes: SsrNode[]; needsEnhancer: boolean }> = Object.freeze({
  nodes: Object.freeze([]) as unknown as SsrNode[],
  needsEnhancer: false,
});

export class SsrPluginHost {
  readonly kernel: Kernel;
  readonly reconciler: PluginReconciler;
  private nextId = 1;

  private readonly pages = new Map<string, SsrPageDefinition<unknown>>();
  private readonly orderedPagesCache = { dirty: false, pages: [] as SsrPageDefinition<unknown>[] };
  private readonly pluginEntries = new Map<string, RegisteredSsrPluginEntry>();
  private readonly liveFragments = new Map<string, SsrLiveFragmentDefinition>();
  private readonly slots = new Map<string, OrderedSlotItem[]>();
  private readonly dirtySlots = new Set<string>();
  private readonly navItems: OrderedNavItem[] = [];
  private navDirty = false;
  private readonly enhancerTriggers = new Set<(ctx: SsrEnhancerPredicateContext) => boolean>();
  private readonly proseEmbeds = new Map<string, SsrProseEmbedProvider>();
  private readonly batchContributors: Record<SsrPageBatchKind, SsrPageBatchContributor[]> = {
    entry: [],
    entries: [],
  };

  constructor(entries: readonly RegisteredSsrPluginEntry[]) {
    this.kernel = createKernel();
    this.reconciler = new PluginReconciler(this.kernel);
    this.reconciler.registerAll(entries);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      this.pluginEntries.set(entry.id, entry);
    }

    const registry: SsrRegistryService = {
      addPage: (def) => {
        this.pages.set(def.id, def as SsrPageDefinition<unknown>);
        this.orderedPagesCache.dirty = true;
        return () => {
          if (this.pages.get(def.id) === def) {
            this.pages.delete(def.id);
            this.orderedPagesCache.dirty = true;
          }
        };
      },
      addSlot: (slot, provider, options) => {
        const list = this.slots.get(slot) ?? [];
        const entry: OrderedSlotItem = {
          id: this.nextId++,
          order: options?.order ?? 0,
          provider,
        };
        list.push(entry);
        this.slots.set(slot, list);
        this.dirtySlots.add(slot);
        return () => {
          const cur = this.slots.get(slot);
          if (!cur) return;
          const idx = cur.indexOf(entry);
          if (idx !== -1) cur.splice(idx, 1);
        };
      },
      addNavItem: (provider, options) => {
        const entry: OrderedNavItem = {
          id: this.nextId++,
          order: options?.order ?? 50,
          provider,
        };
        this.navItems.push(entry);
        this.navDirty = true;
        return () => {
          const idx = this.navItems.indexOf(entry);
          if (idx !== -1) this.navItems.splice(idx, 1);
        };
      },
      addLiveFragment: (name, def) => {
        this.liveFragments.set(name, def);
        return () => {
          if (this.liveFragments.get(name) === def) {
            this.liveFragments.delete(name);
          }
        };
      },
      registerEnhancerTrigger: (predicate) => {
        this.enhancerTriggers.add(predicate);
        return () => {
          this.enhancerTriggers.delete(predicate);
        };
      },
      extendPageBatch: (kind, contributor) => {
        this.batchContributors[kind].push(contributor);
        return () => {
          const idx = this.batchContributors[kind].indexOf(contributor);
          if (idx !== -1) this.batchContributors[kind].splice(idx, 1);
        };
      },
      addProseEmbed: (type, provider) => {
        const normalized = type.trim().toLowerCase();
        this.proseEmbeds.set(normalized, provider);
        return () => {
          if (this.proseEmbeds.get(normalized) === provider) {
            this.proseEmbeds.delete(normalized);
          }
        };
      },
    };

    this.kernel.provide("ssr", registry);
  }

  isModuleEnabled(id: string, modules: Readonly<Record<string, boolean>>): boolean {
    const entry = this.pluginEntries.get(id);
    if (entry?.locked) return true;
    return modules[id] ?? entry?.defaultEnabled ?? true;
  }

  reconcile(
    modules: Readonly<Record<string, boolean>>,
    epoch?: number | null,
  ): Promise<boolean> | boolean {
    if (epoch !== undefined && epoch !== null && this.reconciler.isUpToDate(epoch)) {
      return false;
    }
    return this.reconciler.reconcile(modules, undefined, epoch ?? undefined);
  }

  getBatchContributors(kind: SsrPageBatchKind): FastBatchContributor[] {
    const list = this.batchContributors[kind];
    if (list.length === 0) return [];
    return list.map(wrapBatchContributor);
  }

  getLiveFragments(): ReadonlyMap<string, SsrLiveFragmentDefinition> {
    return this.liveFragments;
  }

  getPage(id: string): SsrPageDefinition<unknown> | undefined {
    return this.pages.get(id);
  }

  private getOrderedPages(): readonly SsrPageDefinition<unknown>[] {
    if (this.orderedPagesCache.dirty) {
      this.orderedPagesCache.pages = [...this.pages.values()].sort(
        (a, b) => (b.priority ?? 0) - (a.priority ?? 0),
      );
      this.orderedPagesCache.dirty = false;
    }
    return this.orderedPagesCache.pages;
  }

  async matchAndLoadPage(
    path: string,
    url: URL,
    db: D1Database,
    site: Record<string, unknown> | undefined,
    locale?: string,
    options?: { siteHint?: Record<string, unknown>; execCtx?: SsrExecutionContext },
  ): Promise<MatchedSsrPage | null> {
    const orderedPages = this.getOrderedPages();
    const resolvedSite = site ?? options?.siteHint ?? {};
    const siteHint = options?.siteHint ?? site;
    for (let i = 0; i < orderedPages.length; i++) {
      const def = orderedPages[i]!;
      const params = def.match(path);
      if (!params) continue;
      const loaded = await def.load(
        {
          path,
          url,
          db: db as unknown as RinD1Database,
          site: resolvedSite,
          preloadedSite: site,
          siteHint,
          locale,
          execCtx: options?.execCtx,
          getBatchContributors: (kind) => this.getBatchContributors(kind),
          loadProseEmbeds: (html, opts) =>
            this.loadProseEmbeds(html, {
              db: db as unknown as RinD1Database,
              entry: opts?.entry,
              locale: opts?.locale ?? locale ?? "zh-CN",
            }),
        },
        params,
      );
      if (loaded) {
        return { def, loaded };
      }
    }
    return null;
  }

  async collectMirrorPaths(
    ctx: SsrMirrorPathsContext,
    options?: { pluginId?: string },
  ): Promise<string[]> {
    const orderedPages = this.getOrderedPages();
    const filterPluginId = options?.pluginId;
    const uniquePaths = new Set<string>();
    for (let i = 0; i < orderedPages.length; i++) {
      const page = orderedPages[i]!;
      if (
        filterPluginId &&
        page.pluginId !== filterPluginId &&
        page.id !== filterPluginId &&
        !page.id.startsWith(`${filterPluginId}:`)
      ) {
        continue;
      }
      if (typeof page.mirrorPaths !== "function") continue;
      try {
        const rawPaths = await page.mirrorPaths(ctx);
        for (const raw of rawPaths) {
          if (typeof raw !== "string") continue;
          const trimmed = raw.trim();
          if (!trimmed.startsWith("/")) continue;
          const normalized = trimmed.length > 1 ? trimmed.replace(/\/+$/, "") || "/" : "/";
          uniquePaths.add(normalized);
        }
      } catch (err) {
        console.warn(`[ssr-host] Failed to collect mirrorPaths for page "${page.id}":`, err);
      }
    }
    return [...uniquePaths];
  }

  getNavItems(site: ThemeSiteViewModel | Record<string, unknown>): SsrNavItemInput[] {
    if (this.navDirty) {
      this.navItems.sort((a, b) => (a.order !== b.order ? a.order - b.order : a.id - b.id));
      this.navDirty = false;
    }
    const out: SsrNavItemInput[] = [];
    for (let i = 0; i < this.navItems.length; i++) {
      const item = this.navItems[i]!.provider(site as Record<string, unknown>);
      if (item) out.push(item);
    }
    return out;
  }

  renderSlot(
    slot: SsrSlotName,
    ctx: SsrSlotContext,
  ): Readonly<{ nodes: SsrNode[]; needsEnhancer: boolean }> {
    const list = this.slots.get(slot);
    if (!list || list.length === 0) {
      return EMPTY_SLOT_RESULT;
    }
    if (this.dirtySlots.has(slot)) {
      list.sort((a, b) => (a.order !== b.order ? a.order - b.order : a.id - b.id));
      this.dirtySlots.delete(slot);
    }
    const nodes: SsrNode[] = [];
    let needsEnhancer = false;
    for (let i = 0; i < list.length; i++) {
      const res = list[i]!.provider(ctx);
      if (res === null || res === undefined) continue;
      if (typeof res === "object" && "node" in res && !("type" in res)) {
        const contrib = res as { node?: unknown; needsEnhancer?: boolean };
        if (contrib.node !== null && contrib.node !== undefined) {
          nodes.push(contrib.node as SsrNode);
        }
        if (contrib.needsEnhancer) needsEnhancer = true;
      } else {
        nodes.push(res as SsrNode);
      }
    }
    return { nodes, needsEnhancer };
  }

  async loadProseEmbeds(
    html: string,
    ctx: { db: RinD1Database; entry?: Record<string, unknown>; locale: string },
  ): Promise<SsrLoadedProseEmbeds | null> {
    if (!html?.includes("data-rin-embed=")) return null;
    const refs = parseProseEmbedPlaceholders(html);
    if (refs.length === 0) return null;

    const keySets = new Map<string, Set<string>>();
    for (const ref of refs) {
      let set = keySets.get(ref.type);
      if (!set) {
        set = new Set();
        keySets.set(ref.type, set);
      }
      set.add(ref.key);
    }

    const keysByType: Record<string, readonly string[]> = {};
    const dataByType: Record<string, unknown> = {};
    const tasks: Promise<void>[] = [];

    for (const [type, keySet] of keySets) {
      const keys = [...keySet];
      keysByType[type] = keys;
      const provider = this.proseEmbeds.get(type);
      if (!provider?.loadBatch) continue;
      tasks.push(
        Promise.resolve()
          .then(() =>
            provider.loadBatch!({
              db: ctx.db,
              keys,
              entry: ctx.entry,
              locale: ctx.locale,
            }),
          )
          .then((data) => {
            dataByType[type] = data;
          })
          .catch((err) => {
            console.error(`[ssr-host] Failed to load prose embeds for "${type}":`, err);
          }),
      );
    }

    if (tasks.length > 0) {
      await Promise.all(tasks);
    }

    return { refs, dataByType, keysByType };
  }

  renderProseEmbeds(
    html: string,
    loaded: SsrLoadedProseEmbeds | null | undefined,
    ctx: {
      site: Record<string, unknown>;
      model: Record<string, unknown>;
      renderIsland: SsrRenderIslandFn;
    },
  ): string {
    if (!html?.includes("data-rin-embed=")) return html;
    return replaceProseEmbedPlaceholders(html, (ref) => {
      const provider = this.proseEmbeds.get(ref.type);
      if (!provider) return "";
      try {
        const node = provider.render({
          key: ref.key,
          data: loaded?.dataByType[ref.type],
          site: ctx.site,
          model: ctx.model,
          renderIsland: ctx.renderIsland,
        });
        if (node === null || node === undefined || node === false) return "";
        return typeof node === "string" ? node : renderNode(node as SsrNode);
      } catch (err) {
        console.error(`[ssr-host] Failed to render prose embed "${ref.type}:${ref.key}":`, err);
        return "";
      }
    });
  }

  checkEnhancerTriggers(ctx: SsrEnhancerPredicateContext): boolean {
    for (const fn of this.enhancerTriggers) {
      if (fn(ctx)) return true;
    }
    return false;
  }
}

let defaultSsrHost: SsrPluginHost | null = null;

export function getSsrPluginHost(): SsrPluginHost {
  if (!defaultSsrHost) {
    defaultSsrHost = new SsrPluginHost(getWorkerAppConfig().ssrPlugins);
  }
  return defaultSsrHost;
}

export function createTestSsrHost(extra: readonly RegisteredSsrPluginEntry[] = []): SsrPluginHost {
  return new SsrPluginHost([...getWorkerAppConfig().ssrPlugins, ...extra]);
}

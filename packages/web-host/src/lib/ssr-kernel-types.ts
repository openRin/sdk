import type { ReconcilePluginEntry } from "@openrin/plugin-kernel";
import type {
  SsrNavItemProvider,
  SsrPageDefinition,
  SsrPageLoadResult,
  SsrPluginDefinition,
  SsrSlotProvider,
} from "@openrin/plugin-kernel/ssr";

export interface FastBatchContributor {
  buildFilter?: (
    session: unknown,
    ctx: Record<string, unknown>,
  ) => {
    whereSql: string;
    whereArgs: readonly unknown[];
    rtt1Statements?: D1PreparedStatement[];
    parseRtt1?: (
      results: D1Result<unknown>[],
      offset: number,
      state: Record<string, unknown>,
    ) => number;
  } | null;
  buildStatements: (session: unknown, ctx: Record<string, unknown>) => D1PreparedStatement[];
  parseResults: (
    results: D1Result<unknown>[],
    offset: number,
    state: Record<string, unknown>,
  ) => number;
  afterBatch?: (
    session: unknown,
    ctx: { mediaUrls: readonly string[] } & Record<string, unknown>,
    state: Record<string, unknown>,
  ) => Promise<void>;
}

export interface RegisteredSsrPluginEntry extends ReconcilePluginEntry {
  readonly load: () => SsrPluginDefinition | Promise<SsrPluginDefinition>;
}

export interface OrderedSlotItem {
  id: number;
  order: number;
  provider: SsrSlotProvider;
}

export interface OrderedNavItem {
  id: number;
  order: number;
  provider: SsrNavItemProvider;
}

export interface MatchedSsrPage {
  readonly def: SsrPageDefinition<unknown>;
  readonly loaded: SsrPageLoadResult<unknown>;
}

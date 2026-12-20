import type { RinD1Database, RinD1Result } from "@openrin/contracts/lite";
import type { ReconcilePluginEntry } from "@openrin/plugin-kernel";
import type {
  SsrNavItemProvider,
  SsrPageBatchContributor,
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

export function wrapBatchContributor(contributor: SsrPageBatchContributor): FastBatchContributor {
  let activeContrib: ReturnType<SsrPageBatchContributor> = null;
  return {
    buildFilter(session, ctx) {
      const plan = contributor({
        db: session as unknown as RinD1Database,
        params: ctx as Record<string, unknown>,
      })?.filter;
      if (!plan) return null;
      return {
        whereSql: plan.whereSql,
        whereArgs: plan.whereArgs,
        rtt1Statements: plan.rtt1Statements as unknown as D1PreparedStatement[],
        parseRtt1: plan.parseRtt1
          ? (results, offset, state) => {
              const len = plan.rtt1Statements?.length ?? 0;
              plan.parseRtt1!(
                results.slice(offset, offset + len) as unknown as RinD1Result[],
                state as Record<string, unknown>,
              );
              return len;
            }
          : undefined,
      };
    },
    buildStatements(session, ctx) {
      activeContrib = contributor({
        db: session as unknown as RinD1Database,
        params: ctx as Record<string, unknown>,
      });
      return (activeContrib?.statements ?? []) as unknown as D1PreparedStatement[];
    },
    parseResults(results, offset, state) {
      if (!activeContrib?.parse) return activeContrib?.statements?.length ?? 0;
      const len = activeContrib.statements?.length ?? 0;
      activeContrib.parse(
        results.slice(offset, offset + len) as unknown as RinD1Result[],
        state as Record<string, unknown>,
      );
      return len;
    },
    async afterBatch(session, ctx, state) {
      if (!activeContrib) {
        activeContrib = contributor({
          db: session as unknown as RinD1Database,
          params: ctx,
        });
      }
      if (activeContrib?.afterBatch) {
        await activeContrib.afterBatch(
          session as unknown as RinD1Database,
          ctx,
          state as Record<string, unknown>,
        );
      }
    },
  };
}

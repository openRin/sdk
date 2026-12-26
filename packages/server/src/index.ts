import type {
  BuildInfoDTO,
  BuiltinNavItemDTO,
  FeatureManifest,
  HealthBindingKey,
  Permission,
  PublicSiteConfig,
  ThemeMetadata,
} from "@openrin/contracts";
import { hasPermission } from "@openrin/core";
import { EdgeD1Driver } from "@openrin/edge-core/drivers";
import type { Kernel } from "@openrin/plugin-kernel";
import {
  normalizePrimaryD1Env,
  resolveMirrorBucket,
  resolvePrimaryD1,
} from "./bindings/cf-bindings.ts";
import type { RinEnv, ServerEnv } from "./env.ts";
import {
  type AotPluginDispatch,
  attachHostToApp,
  type RegisteredServerPluginEntry,
  ServerPluginHost,
} from "./host/plugin-host.ts";
import { Router } from "./host/router.ts";
import { AppError, handleAppError, localizedErrorPayload } from "./infra/errors.ts";
import { isPublicFallbackTag, lookupAffectedPages } from "./infra/input-provenance.ts";
import { serverTimingMiddleware } from "./infra/timing.ts";
import { requireAuth, resolveAuthMiddleware } from "./middleware/auth.ts";
import { dynamicCorsMiddleware } from "./middleware/cors.ts";
import { d1SessionMiddleware } from "./middleware/d1-session.ts";

export interface CreateApiAppOptions {
  themes?: readonly ThemeMetadata[];
  plugins?: readonly RegisteredServerPluginEntry[];
  communityPlugins?: readonly RegisteredServerPluginEntry[];
  featureManifests?: readonly FeatureManifest[];
  lockedModuleIds?: readonly string[];
  declaredBindings?: readonly HealthBindingKey[];
  buildInfo?: BuildInfoDTO;
  /** Whether the embedded Admin SPA was built for this app (defaults to true). */
  hasAdmin?: boolean;
  aotDispatch?: AotPluginDispatch;
  onKernelInit?: (kernel: Kernel) => void;
  getBuiltinNavItems?: (
    site: PublicSiteConfig,
    env: RinEnv,
  ) => Promise<readonly BuiltinNavItemDTO[]> | readonly BuiltinNavItemDTO[];
}

export function createApiApp(options: CreateApiAppOptions = {}): Router<ServerEnv> {
  const themes = options.themes ?? [];
  const staticLockedIds = options.lockedModuleIds ?? [];
  const app = new Router<ServerEnv>();
  const richManifestById = new Map((options.featureManifests ?? []).map((m) => [m.id, m]));
  const allPlugins = [...(options.plugins ?? []), ...(options.communityPlugins ?? [])].map((p) => {
    const rich = richManifestById.get(p.id);
    if (
      rich &&
      (rich.i18n ||
        rich.description ||
        rich.affectsPublicSite !== undefined ||
        rich.usesProseEnhancer !== undefined ||
        !p.manifest.i18n)
    ) {
      const affectsPublicSite = rich.affectsPublicSite ?? p.manifest.affectsPublicSite;
      const usesProseEnhancer = rich.usesProseEnhancer ?? p.manifest.usesProseEnhancer;
      return {
        ...p,
        manifest: {
          ...rich,
          ...(affectsPublicSite !== undefined ? { affectsPublicSite } : {}),
          ...(usesProseEnhancer !== undefined ? { usesProseEnhancer } : {}),
          locked: Boolean(p.locked || p.manifest.locked || rich.locked),
        },
      };
    }
    return p;
  });

  const host = new ServerPluginHost(
    app,
    undefined as unknown as D1Database,
    allPlugins,
    staticLockedIds,
    options.aotDispatch,
  );
  host.kernel.provide("internalFetch", (req, env, execCtx) =>
    app.fetch(req, env as RinEnv, execCtx as ExecutionContext),
  );
  host.kernel.provide("themes" as never, themes as never);
  if (options.buildInfo) {
    host.kernel.provide("buildInfo" as never, options.buildInfo as never);
  }
  options.onKernelInit?.(host.kernel);
  attachHostToApp(app, host);
  const serverManifests = host.getAllManifests();
  const seenManifestIds = new Set(serverManifests.map((m) => m.id));
  const moduleManifests: FeatureManifest[] = [...serverManifests];
  for (const manifest of options.featureManifests ?? []) {
    if (!seenManifestIds.has(manifest.id)) {
      seenManifestIds.add(manifest.id);
      moduleManifests.push(manifest);
    }
  }

  app.beforeDispatch((c, path) => {
    const resolvedEnv = normalizePrimaryD1Env(c.env);
    c.set("pluginHost", host);
    const db = resolvedEnv?.DB ?? resolvePrimaryD1(resolvedEnv)?.binding;
    if (!db) {
      return;
    }
    return host.reconcileForPath(path, resolvedEnv, db);
  });

  app.use("*", serverTimingMiddleware);
  app.use("*", async (c, next) => {
    await next();
    const resHeaders = c.res.headers;
    const isAdmin = c.req.path === "/admin" || c.req.path.startsWith("/admin/");
    if (!resHeaders.has("X-Content-Type-Options")) {
      c.header("X-Content-Type-Options", "nosniff");
    }
    if (!resHeaders.has("Referrer-Policy")) {
      c.header("Referrer-Policy", "strict-origin-when-cross-origin");
    }
    if (isAdmin) {
      if (!resHeaders.has("Permissions-Policy")) {
        c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
      }
      const ct = (resHeaders.get("content-type") ?? "").toLowerCase();
      if (ct.includes("text/html")) {
        if (!resHeaders.has("X-Frame-Options")) {
          c.header("X-Frame-Options", "DENY");
        }
        if (!resHeaders.has("Content-Security-Policy")) {
          c.header("Content-Security-Policy", "frame-ancestors 'none'");
        }
      }
    }
  });
  app.use("*", d1SessionMiddleware);
  app.use("*", dynamicCorsMiddleware);
  app.use("*", resolveAuthMiddleware);
  app.use("*", async (c, next) => {
    const end = c.get("timing").start("handler");
    try {
      await next();
    } finally {
      end();
    }
  });

  app.lazy("/v1/health", () =>
    import("./routes/health.ts").then((m) =>
      m.createHealthRoutes(
        options.declaredBindings,
        options.buildInfo?.appVersion ?? options.buildInfo?.sdkVersion,
        options.hasAdmin !== false,
      ),
    ),
  );

  app.lazy("/v1/admin/assets", () =>
    import("./routes/admin-assets.ts").then((m) => m.createAdminAssetsRoutes()),
  );
  app.lazy("/v1/admin/tasks", () =>
    import("./routes/admin-tasks.ts").then((m) => m.createAdminTasksRoutes(host)),
  );

  app.lazy("/v1/admin/resources", async () =>
    host.resources.createRouter<ServerEnv>({
      getDb: (c) => new EdgeD1Driver(c.get("db")),
      requireAuth: requireAuth,
      checkPermission: (c, perm) => {
        const user = c.get("user");
        if (!user || !hasPermission(user.role, perm as Permission)) {
          throw new AppError("FORBIDDEN", 403, "common.insufficientPermissions");
        }
      },
      onInvalidateTags: async (tags, c) => {
        if (tags.length === 0) return;
        const lookup = await lookupAffectedPages(
          c.get("rawDb"),
          tags,
          200,
          resolveMirrorBucket(c.env)?.bucket,
        );
        if (
          lookup.paths.length > 0 ||
          lookup.overflow ||
          (!lookup.hasIndex && tags.some(isPublicFallbackTag))
        ) {
          await host.state.bumpCacheEpoch();
        }
      },
    }),
  );
  app.lazy("/v1/admin/plugins", () =>
    import("./routes/admin-plugins-runtime.ts").then((m) =>
      m.createAdminPluginRuntimeRoutes(host, themes, moduleManifests, staticLockedIds),
    ),
  );
  app.lazy("/v1/admin/settings", () =>
    import("./routes/admin-settings.ts").then((m) =>
      m.createAdminSettingsRoutes(
        themes,
        moduleManifests,
        staticLockedIds,
        host,
        options.getBuiltinNavItems,
      ),
    ),
  );
  app.lazy("/v1/admin", () =>
    import("./routes/admin-system.ts").then((m) =>
      m.createAdminSystemRoutes(themes, moduleManifests, staticLockedIds, host),
    ),
  );

  app.lazy("/v1/site", () =>
    import("./routes/public.ts").then((m) =>
      m.createPublicSiteRoutes(themes, moduleManifests, staticLockedIds),
    ),
  );

  app.notFound(async (c) =>
    c.json(await localizedErrorPayload(c, "NOT_FOUND", "common.endpointNotFound"), 404),
  );
  app.onError(handleAppError);

  return app;
}

export {
  detectCloudflareBindings,
  normalizePrimaryD1Env,
  type ResolvedD1Binding,
  resolveAllD1Bindings,
  resolveAnalyticsEngine,
  resolveImagesBinding,
  resolveMirrorBucket,
  resolvePrimaryD1,
  resolveR2Bucket,
  resolveRateLimiter,
  resolveTaskQueue,
  resolveWorkersAi,
} from "./bindings/cf-bindings.ts";
export type { RinEnv, ServerEnv } from "./env.ts";
export {
  type AotPluginDispatch,
  extractMigrationPluginId,
  filterEnabledPluginMigrations,
  getHostForApp,
  invalidateServerPluginSnapshot,
  type RegisteredServerPluginEntry,
  ServerPluginHost,
} from "./host/plugin-host.ts";
export { Router } from "./host/router.ts";

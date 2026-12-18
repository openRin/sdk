import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { cacheScopeMiddleware } from "@openrin/server/cache-scope";
import { registerManifestRoutes } from "./deploy-manifest-routes.ts";
import { registerSyncRoutes } from "./deploy-sync-routes.ts";

export type { StoredPluginDeployConfig } from "./deploy-store.ts";

export function createPluginDeployRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("site:manage"));
  app.use("*", cacheScopeMiddleware("none"));

  registerManifestRoutes(app);
  registerSyncRoutes(app);

  return app;
}

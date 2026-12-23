import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { registerManifestRoutes } from "./deploy-manifest-routes.ts";
import { registerSyncRoutes } from "./deploy-sync-routes.ts";
import { fetchOfficialPluginCatalog } from "./official-catalog.ts";

export type { StoredPluginDeployConfig } from "./deploy-store.ts";

export function createPluginDeployRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("site:manage"));

  app.get("/catalog", async (c) => {
    c.header("Cache-Control", "no-store");
    const refresh = c.req.query("refresh") === "1";
    return c.json(await fetchOfficialPluginCatalog({ refresh }));
  });

  registerManifestRoutes(app);
  registerSyncRoutes(app);

  return app;
}

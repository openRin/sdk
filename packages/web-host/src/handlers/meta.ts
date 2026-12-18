import type { PublicSiteConfig } from "@openrin/contracts/lite";
import type { RinEnv } from "@openrin/server";
import { createPublicMetaApp } from "@openrin/server/meta";
import { getWorkerAppConfig } from "../runtime-config.ts";

let metaApp: ReturnType<typeof createPublicMetaApp> | null = null;

export interface MetaRequestOptions {
  preloadedSite?: PublicSiteConfig;
}

export async function handleMetaRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
  _options?: MetaRequestOptions,
): Promise<Response> {
  if (!metaApp) {
    metaApp = createPublicMetaApp({
      extraRoutes: getWorkerAppConfig().hooks?.metaExtraRoutes,
    });
  }
  return metaApp.fetch(request, env, ctx);
}

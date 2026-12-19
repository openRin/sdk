import type { PublicSiteConfig } from "@openrin/contracts/lite";
import type { RinEnv } from "@openrin/server";
import { createPublicMetaAppAsync } from "@openrin/server/meta";
import { getWorkerAppConfig } from "../runtime-config.ts";

let metaAppPromise: ReturnType<typeof createPublicMetaAppAsync> | null = null;

export interface MetaRequestOptions {
  preloadedSite?: PublicSiteConfig;
}

export async function handleMetaRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
  _options?: MetaRequestOptions,
): Promise<Response> {
  if (!metaAppPromise) {
    metaAppPromise = createPublicMetaAppAsync({
      extraRoutes: getWorkerAppConfig().hooks?.metaExtraRoutes,
    }).catch((err) => {
      metaAppPromise = null;
      throw err;
    });
  }
  const metaApp = await metaAppPromise;
  return metaApp.fetch(request, env, ctx);
}

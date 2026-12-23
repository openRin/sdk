import type { PublicSiteConfig } from "@openrin/contracts/lite";
import type { RinEnv } from "@openrin/server";
import { wrapD1ForReadTrace } from "@openrin/server/input-provenance";
import { createPublicMetaAppAsync } from "@openrin/server/meta";
import { ensurePrivatePluginPrefixesRegistered } from "../lib/provenance.ts";
import { getWorkerAppConfig } from "../runtime-config.ts";

let metaAppPromise: ReturnType<typeof createPublicMetaAppAsync> | null = null;

export interface MetaRequestOptions {
  preloadedSite?: PublicSiteConfig;
  traceDeps?: Set<string>;
}

export async function handleMetaRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
  options?: MetaRequestOptions,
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
  if (options?.traceDeps) {
    ensurePrivatePluginPrefixesRegistered(getWorkerAppConfig());
  }
  const tracedEnv =
    options?.traceDeps && env?.DB
      ? { ...env, DB: wrapD1ForReadTrace(env.DB, options.traceDeps) }
      : env;
  return metaApp.fetch(request, tracedEnv, ctx);
}

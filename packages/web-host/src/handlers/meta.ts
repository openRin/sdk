import type { RinEnv } from "@openrin/server";
import { createPublicMetaApp } from "@openrin/server/meta";
import { getWorkerAppConfig } from "../runtime-config.ts";

let metaApp: ReturnType<typeof createPublicMetaApp> | null = null;

export async function handleMetaRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  if (!metaApp) {
    metaApp = createPublicMetaApp({
      extraRoutes: getWorkerAppConfig().hooks?.metaExtraRoutes,
    });
  }
  return metaApp.fetch(request, env, ctx);
}

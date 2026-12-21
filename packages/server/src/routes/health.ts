import type { HealthBindingKey, HealthResponse } from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import {
  detectCloudflareBindings,
  normalizePrimaryD1Env,
  resolveMirrorBucket,
} from "../bindings/cf-bindings.ts";
import type { RinEnv, ServerEnv } from "../env.ts";
import { Router } from "../host/router.ts";

async function buildHealthPayload(
  db: D1Database | null | undefined,
  env: RinEnv,
  declaredBindings?: readonly HealthBindingKey[],
  appVersion?: string,
  embeddedAdminBuilt = true,
): Promise<{ payload: HealthResponse; ok: boolean }> {
  let dbOk = false;
  let initialized = false;

  if (db) {
    try {
      const row = await db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.SITE_INITIALIZED)
        .first<{ value_json?: string }>();
      dbOk = true;
      initialized = row?.value_json === "true";
    } catch {
      dbOk = false;
    }
  }

  const detected = detectCloudflareBindings(env);
  const mirror = resolveMirrorBucket(env);

  const payload: HealthResponse = {
    ok: dbOk,
    initialized,
    version: appVersion || "1.0.0",
    embeddedAdminEnabled: embeddedAdminBuilt && env.RIN_DISABLE_EMBEDDED_ADMIN !== "true",
    bindings: {
      db: dbOk,
      r2: Boolean(detected.r2),
      siteMirror: Boolean(mirror),
      queue: Boolean(detected.queue),
      images: Boolean(detected.images),
      rateLimiter: Boolean(detected.rateLimiter),
      ai: Boolean(detected.ai),
      analyticsEngine: Boolean(detected.analyticsEngine),
      email: Boolean(detected.email),
    },
    bindingNames: {
      r2: detected.r2?.bindingName ?? null,
      siteMirror: mirror?.bindingName ?? null,
      queue: detected.queue?.bindingName ?? null,
      images: detected.images?.bindingName ?? null,
      rateLimiter: detected.rateLimiter?.bindingName ?? null,
      ai: detected.ai?.bindingName ?? null,
      analyticsEngine: detected.analyticsEngine?.bindingName ?? null,
      email: detected.email?.bindingName ?? null,
    },
    ...(declaredBindings ? { declaredBindings: [...declaredBindings] } : {}),
  };

  return { payload, ok: dbOk };
}

export async function handleHealthRequest(
  env: RinEnv,
  isHead = false,
  declaredBindings?: readonly HealthBindingKey[],
  appVersion?: string,
  embeddedAdminBuilt = true,
): Promise<Response> {
  const resolvedEnv = normalizePrimaryD1Env(env);
  const { payload, ok } = await buildHealthPayload(
    resolvedEnv.DB,
    resolvedEnv,
    declaredBindings,
    appVersion,
    embeddedAdminBuilt,
  );
  const status = ok ? 200 : 503;
  if (isHead) {
    return new Response(null, {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }
  return Response.json(payload, { status });
}

export function createHealthRoutes(
  declaredBindings?: readonly HealthBindingKey[],
  appVersion?: string,
  embeddedAdminBuilt = true,
) {
  const app = new Router<ServerEnv>();

  app.get("/", async (c) => {
    const { payload, ok } = await buildHealthPayload(
      c.get("db"),
      c.env,
      declaredBindings,
      appVersion,
      embeddedAdminBuilt,
    );
    return c.json(payload, ok ? 200 : 503);
  });

  return app;
}

import {
  type ApiErrorCode,
  type ApiErrorResponse,
  type Schema,
  type SupportedLocale,
  v,
} from "@openrin/contracts";
import type { ServerErrorKey } from "@openrin/i18n/errors";
import { resolveRequestLocale } from "@openrin/i18n/routing";
import type {
  ContentfulStatusCode,
  EnvSpec,
  MiddlewareHandler,
  RouterContext,
} from "../host/router.ts";

export type { ServerErrorKey };

export interface AppErrorOptions {
  params?: Record<string, string | number>;
  details?: unknown;
}

export function resolveRequestLocaleFromContext(c: RouterContext<EnvSpec>): SupportedLocale {
  return resolveRequestLocale(c.req.header("Accept-Language"), c.req.header("X-Rin-Locale"), "en");
}

export class AppError extends Error {
  readonly code: ApiErrorCode;
  readonly status: ContentfulStatusCode;
  readonly messageKey?: ServerErrorKey;
  readonly params?: Record<string, string | number>;
  readonly details?: unknown;

  constructor(
    code: ApiErrorCode,
    status: ContentfulStatusCode,
    messageKey: ServerErrorKey,
    options?: AppErrorOptions,
  ) {
    super(messageKey);
    this.code = code;
    this.status = status;
    this.messageKey = messageKey;
    this.params = options?.params;
    this.details = options?.details;
  }

  static raw(
    code: ApiErrorCode,
    status: ContentfulStatusCode,
    message: string,
    details?: unknown,
  ): AppError {
    const err = new AppError(code, status, message as ServerErrorKey, { details });
    (err as { messageKey?: ServerErrorKey }).messageKey = undefined;
    return err;
  }
}

export function errorPayload(
  code: ApiErrorCode,
  message: string,
  details?: unknown,
  messageKey?: ServerErrorKey,
  params?: Record<string, string | number>,
): ApiErrorResponse {
  return {
    error: {
      code,
      message,
      ...(messageKey ? { messageKey } : {}),
      ...(params ? { params } : {}),
      ...(details !== undefined ? { details } : {}),
    },
  };
}

export async function localizedErrorPayload(
  c: RouterContext<EnvSpec>,
  code: ApiErrorCode,
  key: ServerErrorKey,
  options?: AppErrorOptions,
): Promise<ApiErrorResponse> {
  const { translateServerError } = await import("@openrin/i18n/errors");
  const locale = resolveRequestLocaleFromContext(c);
  const message = translateServerError(locale, key, options?.params);
  return errorPayload(code, message, options?.details, key, options?.params);
}

export async function validationErrorResponse(
  c: RouterContext<EnvSpec>,
  key: ServerErrorKey,
  issues: unknown,
): Promise<Response> {
  return c.json(await localizedErrorPayload(c, "VALIDATION_ERROR", key, { details: issues }), 400);
}

export function validateJson<TIn, TOut>(
  schema: Schema<TIn, TOut>,
  errorKey: ServerErrorKey,
): MiddlewareHandler {
  return async (c, next) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return validationErrorResponse(c, errorKey, [{ message: "Invalid JSON body" }]);
    }
    const result = v.safeParse(schema, rawBody);
    if (!result.success) {
      return validationErrorResponse(c, errorKey, result.issues);
    }
    c._valid.json = result.output as TOut;
    await next();
  };
}

const D1_QUOTA_ERROR_RE =
  /\bD1_ERROR\b.*(?:daily row (?:write|read) limit|exceeded.*(?:quota|limit)|storage limit|free tier)/i;
const D1_READONLY_ERROR_RE =
  /attempt to write a readonly database|SQLITE_READONLY|database is read-only|cannot write/i;

export function isD1QuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return D1_QUOTA_ERROR_RE.test(msg);
}

export function isD1ReadOnlyOrQuotaError(err: unknown): boolean {
  if (isD1QuotaError(err)) return true;
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return D1_READONLY_ERROR_RE.test(msg);
}

export async function handleAppError(err: Error, c: RouterContext<EnvSpec>): Promise<Response> {
  const { isServerErrorKey, translateServerError } = await import("@openrin/i18n/errors");
  const locale = resolveRequestLocaleFromContext(c);
  if (err instanceof AppError) {
    const validKey =
      err.messageKey && isServerErrorKey(err.messageKey) ? err.messageKey : undefined;
    const message = validKey ? translateServerError(locale, validKey, err.params) : err.message;
    return c.json(errorPayload(err.code, message, err.details, validKey, err.params), err.status);
  }

  const errDetail =
    err instanceof Error ? `${err.name}: ${err.message}\n${err.stack ?? ""}` : String(err);
  if (isD1ReadOnlyOrQuotaError(err)) {
    console.error("D1 quota limit or read-only error:", errDetail);
    return c.json(
      errorPayload(
        "SERVICE_UNAVAILABLE",
        translateServerError(locale, "common.d1QuotaExceeded"),
        undefined,
        "common.d1QuotaExceeded",
      ),
      503,
    );
  }
  console.error("Unhandled server error:", errDetail);
  return c.json(
    errorPayload(
      "INTERNAL_ERROR",
      translateServerError(locale, "common.internalError"),
      undefined,
      "common.internalError",
    ),
    500,
  );
}

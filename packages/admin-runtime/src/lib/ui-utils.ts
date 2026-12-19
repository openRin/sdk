import {
  DEFAULT_LOCALE_TIMEZONES,
  formatDateInTimeZone,
  formatDateTimeInTimeZone,
  isValidTimeZone,
} from "@openrin/contracts";
import { copyToClipboard, toast } from "@openrin/ui";
import { adminBootstrapState } from "./bootstrap-state.ts";
import { ApiClientError } from "./http.ts";
import { getAdminLocale } from "./i18n.ts";

export interface FormatIsoOptions {
  timeZone?: string;
  seconds?: boolean;
}

export function getApiErrorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiClientError ? err.message : fallback;
}

export function toastApiError(err: unknown, fallback: string): void {
  toast.error(getApiErrorMessage(err, fallback));
}

export async function copyWithToast(
  text: string,
  messages: { success: string; error: string },
): Promise<boolean> {
  if (!text) return false;
  return copyToClipboard(text, {
    onSuccess: () => toast.success(messages.success),
    onError: () => toast.error(messages.error),
  });
}

function getBrowserTimeZone(): string | undefined {
  try {
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return detected && isValidTimeZone(detected) ? detected : undefined;
  } catch {
    return undefined;
  }
}

function resolveActiveAdminTimeZone(explicit?: string): string {
  const explicitTrimmed = typeof explicit === "string" ? explicit.trim() : "";
  if (explicitTrimmed && isValidTimeZone(explicitTrimmed)) return explicitTrimmed;

  const siteTz = adminBootstrapState.site?.timezone?.trim();
  if (siteTz && isValidTimeZone(siteTz)) return siteTz;

  return DEFAULT_LOCALE_TIMEZONES[getAdminLocale()] ?? getBrowserTimeZone() ?? "UTC";
}

export function formatIsoDateTime(iso: string | null | undefined, opts?: FormatIsoOptions): string {
  return formatDateTimeInTimeZone(iso, resolveActiveAdminTimeZone(opts?.timeZone), {
    seconds: opts?.seconds ?? true,
  });
}

export function formatIsoDate(
  iso: string | null | undefined,
  opts?: Pick<FormatIsoOptions, "timeZone">,
): string {
  return formatDateInTimeZone(iso, resolveActiveAdminTimeZone(opts?.timeZone));
}

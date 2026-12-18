export interface RemoteWorkerBinding {
  type: string;
  name: string;
  bucket_name?: string;
  jurisdiction?: string;
  namespace_id?: string;
  id?: string;
  database_id?: string;
  queue_name?: string;
  delivery_delay?: number;
  service?: string;
  environment?: string;
  entrypoint?: string;
  index_name?: string;
  dataset?: string;
  certificate_id?: string;
  destination_address?: string;
  allowed_destination_addresses?: string[];
  allowed_sender_addresses?: string[];
  class_name?: string;
  script_name?: string;
  store_id?: string;
  secret_name?: string;
  simple?: { limit?: number; period?: number };
  [key: string]: unknown;
}

export const SKIPPED_BINDING_TYPES = new Set([
  "plain_text",
  "json",
  "secret_text",
  "secret_key",
  "assets",
]);

function collectBindingNames(list: unknown, key: "binding" | "name", target: Set<string>): void {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (item && typeof item === "object") {
      const value = (item as Record<string, unknown>)[key];
      if (typeof value === "string" && value) {
        target.add(value);
      }
    }
  }
}

function collectSingleBindingName(obj: unknown, target: Set<string>): void {
  if (obj && typeof obj === "object") {
    const value = (obj as Record<string, unknown>).binding;
    if (typeof value === "string" && value) {
      target.add(value);
    }
  }
}

export function collectExistingBindingNames(config: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  collectBindingNames(config.d1_databases, "binding", names);
  collectBindingNames(config.r2_buckets, "binding", names);
  collectBindingNames(config.kv_namespaces, "binding", names);
  collectBindingNames(
    (config.queues as Record<string, unknown> | undefined)?.producers,
    "binding",
    names,
  );
  collectBindingNames(config.services, "binding", names);
  collectBindingNames(config.hyperdrive, "binding", names);
  collectBindingNames(config.vectorize, "binding", names);
  collectBindingNames(config.analytics_engine_datasets, "binding", names);
  collectBindingNames(config.mtls_certificates, "binding", names);
  collectBindingNames(config.send_email, "name", names);
  collectBindingNames(
    (config.durable_objects as Record<string, unknown> | undefined)?.bindings,
    "name",
    names,
  );
  collectBindingNames(config.secrets_store_secrets, "binding", names);
  collectBindingNames(config.ratelimits, "name", names);
  collectSingleBindingName(config.assets, names);
  collectSingleBindingName(config.ai, names);
  collectSingleBindingName(config.browser, names);
  collectSingleBindingName(config.images, names);
  collectSingleBindingName(config.version_metadata, names);
  return names;
}

export function pushArrayEntry(
  config: Record<string, unknown>,
  key: string,
  entry: Record<string, unknown>,
): void {
  const existing = Array.isArray(config[key]) ? [...(config[key] as unknown[])] : [];
  existing.push(entry);
  config[key] = existing;
}

export async function fetchRemoteWorkerBindings(options: {
  accountId: string;
  apiToken: string;
  workerName: string;
  fetchImpl?: typeof fetch;
}): Promise<RemoteWorkerBinding[]> {
  const fetchFn = options.fetchImpl ?? fetch;
  const url = `https://api.cloudflare.com/client/v4/accounts/${options.accountId}/workers/scripts/${encodeURIComponent(options.workerName)}/settings`;

  try {
    const res = await fetchFn(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${options.apiToken}`,
      },
    });
    if (res.status === 404) {
      return [];
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.warn(
        `Warning: could not fetch remote bindings for "${options.workerName}" (HTTP ${res.status}): ${detail.slice(0, 200)}`,
      );
      return [];
    }
    const body = (await res.json()) as {
      success?: boolean;
      result?: { bindings?: unknown };
    };
    if (!Array.isArray(body?.result?.bindings)) {
      return [];
    }
    return body.result.bindings.filter(
      (item): item is RemoteWorkerBinding =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as RemoteWorkerBinding).type === "string" &&
        typeof (item as RemoteWorkerBinding).name === "string",
    );
  } catch (err) {
    console.warn(`Warning: failed to fetch remote bindings for "${options.workerName}":`, err);
    return [];
  }
}

import {
  collectExistingBindingNames,
  fetchRemoteWorkerBindings,
  pushArrayEntry,
  type RemoteWorkerBinding,
  SKIPPED_BINDING_TYPES,
} from "./cf-bindings-fetch.ts";

export { fetchRemoteWorkerBindings, type RemoteWorkerBinding };

export function mergeRemoteBindingsIntoWranglerConfig(
  config: Record<string, unknown>,
  remoteBindings: readonly RemoteWorkerBinding[],
): { config: Record<string, unknown>; preserved: string[] } {
  const next: Record<string, unknown> = { ...config };
  const existingNames = collectExistingBindingNames(next);
  const preserved: string[] = [];

  for (const b of remoteBindings) {
    if (!b.name || SKIPPED_BINDING_TYPES.has(b.type) || existingNames.has(b.name)) {
      continue;
    }

    let added = true;
    switch (b.type) {
      case "r2_bucket": {
        if (!b.bucket_name) {
          added = false;
          break;
        }
        pushArrayEntry(next, "r2_buckets", {
          binding: b.name,
          bucket_name: b.bucket_name,
          ...(b.jurisdiction ? { jurisdiction: b.jurisdiction } : {}),
        });
        break;
      }
      case "kv_namespace": {
        if (!b.namespace_id) {
          added = false;
          break;
        }
        pushArrayEntry(next, "kv_namespaces", {
          binding: b.name,
          id: b.namespace_id,
        });
        break;
      }
      case "d1": {
        const databaseId = b.id ?? b.database_id;
        if (!databaseId) {
          added = false;
          break;
        }
        pushArrayEntry(next, "d1_databases", {
          binding: b.name,
          database_id: databaseId,
        });
        break;
      }
      case "queue": {
        if (!b.queue_name) {
          added = false;
          break;
        }
        const queuesObj =
          next.queues && typeof next.queues === "object"
            ? { ...(next.queues as Record<string, unknown>) }
            : {};
        const producers = Array.isArray(queuesObj.producers) ? [...queuesObj.producers] : [];
        producers.push({
          binding: b.name,
          queue: b.queue_name,
          ...(b.delivery_delay !== undefined ? { delivery_delay: b.delivery_delay } : {}),
        });
        queuesObj.producers = producers;
        next.queues = queuesObj;
        break;
      }
      case "service": {
        if (!b.service) {
          added = false;
          break;
        }
        pushArrayEntry(next, "services", {
          binding: b.name,
          service: b.service,
          ...(b.environment ? { environment: b.environment } : {}),
          ...(b.entrypoint ? { entrypoint: b.entrypoint } : {}),
        });
        break;
      }
      case "ai": {
        if (next.ai) {
          added = false;
          break;
        }
        next.ai = { binding: b.name };
        break;
      }
      case "browser": {
        if (next.browser) {
          added = false;
          break;
        }
        next.browser = { binding: b.name };
        break;
      }
      case "images": {
        if (next.images) {
          added = false;
          break;
        }
        next.images = { binding: b.name };
        break;
      }
      case "version_metadata": {
        if (next.version_metadata) {
          added = false;
          break;
        }
        next.version_metadata = { binding: b.name };
        break;
      }
      case "hyperdrive": {
        if (!b.id) {
          added = false;
          break;
        }
        pushArrayEntry(next, "hyperdrive", {
          binding: b.name,
          id: b.id,
        });
        break;
      }
      case "vectorize": {
        if (!b.index_name) {
          added = false;
          break;
        }
        pushArrayEntry(next, "vectorize", {
          binding: b.name,
          index_name: b.index_name,
        });
        break;
      }
      case "analytics_engine": {
        if (!b.dataset) {
          added = false;
          break;
        }
        pushArrayEntry(next, "analytics_engine_datasets", {
          binding: b.name,
          dataset: b.dataset,
        });
        break;
      }
      case "mtls_certificate": {
        if (!b.certificate_id) {
          added = false;
          break;
        }
        pushArrayEntry(next, "mtls_certificates", {
          binding: b.name,
          certificate_id: b.certificate_id,
        });
        break;
      }
      case "send_email": {
        pushArrayEntry(next, "send_email", {
          name: b.name,
          ...(b.destination_address ? { destination_address: b.destination_address } : {}),
          ...(b.allowed_destination_addresses
            ? { allowed_destination_addresses: b.allowed_destination_addresses }
            : {}),
          ...(b.allowed_sender_addresses
            ? { allowed_sender_addresses: b.allowed_sender_addresses }
            : {}),
        });
        break;
      }
      case "durable_object_namespace": {
        if (!b.class_name) {
          added = false;
          break;
        }
        const doObj =
          next.durable_objects && typeof next.durable_objects === "object"
            ? { ...(next.durable_objects as Record<string, unknown>) }
            : {};
        const bindings = Array.isArray(doObj.bindings) ? [...doObj.bindings] : [];
        bindings.push({
          name: b.name,
          class_name: b.class_name,
          ...(b.script_name ? { script_name: b.script_name } : {}),
          ...(b.environment ? { environment: b.environment } : {}),
        });
        doObj.bindings = bindings;
        next.durable_objects = doObj;
        break;
      }
      case "secrets_store_secret": {
        if (!b.store_id || !b.secret_name) {
          added = false;
          break;
        }
        pushArrayEntry(next, "secrets_store_secrets", {
          binding: b.name,
          store_id: b.store_id,
          secret_name: b.secret_name,
        });
        break;
      }
      case "ratelimit": {
        if (
          !b.namespace_id ||
          typeof b.simple?.limit !== "number" ||
          typeof b.simple?.period !== "number"
        ) {
          added = false;
          break;
        }
        pushArrayEntry(next, "ratelimits", {
          name: b.name,
          namespace_id: b.namespace_id,
          simple: {
            limit: b.simple.limit,
            period: b.simple.period,
          },
        });
        break;
      }
      default: {
        added = false;
        break;
      }
    }

    if (added) {
      existingNames.add(b.name);
      preserved.push(`${b.type}:${b.name}`);
    }
  }

  return { config: next, preserved };
}

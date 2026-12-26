import { type MiddlewareHandler, Router } from "@openrin/contracts/router";
import type { Disposer } from "@openrin/plugin-kernel";
import { serializePluginConfigSchema, validatePluginConfig } from "@openrin/plugin-kernel/schema";
import { type EdgeD1Driver, invalidateTableOwnershipCache } from "../drivers/d1-driver.ts";
import {
  deleteD1ResourceRow,
  insertD1ResourceRow,
  queryD1ResourceList,
  updateD1ResourceRow,
} from "./resource-d1.ts";
import {
  type AdminResourceSpec,
  collectFormKeys,
  filterAllowedBody,
  parseActionIds,
  parseResourceListQuery,
  type RegisteredResource,
  type ResourceActionSpec,
  type ResourceUiManifest,
} from "./resource-runtime-types.ts";

export {
  type AdminResourceSpec,
  DEFAULT_MAX_BATCH_IDS,
  defineAdminResource,
  type ResourceActionSpec,
  type ResourceColumnSpec,
  type ResourceFilterSpec,
  type ResourceListQuery,
  type ResourceLocalizedMap,
  type ResourceSourceSpec,
  type ResourceUiManifest,
  type StrictAdminResourceSpec,
  type StrictResourceActionSpec,
  type StrictResourceColumnSpec,
  type StrictResourceFilterOption,
  type StrictResourceFilterSpec,
  type StrictResourceLocalizedMap,
} from "./resource-runtime-types.ts";

export class ResourceRuntimeService {
  private readonly resources = new Map<string, RegisteredResource>();
  private cachedManifest: ResourceUiManifest[] | null = null;

  private key(pluginId: string, resourceId: string): string {
    return `${pluginId}:${resourceId}`;
  }

  register<TRow extends Record<string, unknown> = Record<string, unknown>>(
    pluginId: string,
    spec: AdminResourceSpec<TRow>,
  ): Disposer {
    const k = this.key(pluginId, spec.id);
    const typedSpec = spec as AdminResourceSpec<Record<string, unknown>>;
    const allowedSelectCols = typedSpec.columns.map((col) => col.key);
    const searchableCols = typedSpec.columns.filter((col) => col.searchable).map((col) => col.key);
    const allowedFilterCols = new Set((typedSpec.filters ?? []).map((f) => f.key));
    const allowedWriteCols = typedSpec.form
      ? collectFormKeys(typedSpec.form.fields)
      : new Set<string>();
    const actionsById = new Map<string, ResourceActionSpec>();
    for (const a of typedSpec.actions ?? []) {
      actionsById.set(a.id, a);
    }

    const entry: RegisteredResource = {
      pluginId,
      spec: typedSpec,
      allowedSelectCols,
      searchableCols,
      allowedFilterCols,
      allowedWriteCols,
      actionsById,
    };
    this.resources.set(k, entry);
    this.cachedManifest = null;
    return () => {
      if (this.resources.get(k) === entry) {
        this.resources.delete(k);
        this.cachedManifest = null;
        if (spec.source.kind === "d1-table") {
          invalidateTableOwnershipCache();
        }
      }
    };
  }

  getManifest(): ResourceUiManifest[] {
    if (this.cachedManifest) return this.cachedManifest;
    this.cachedManifest = [...this.resources.values()]
      .sort((a, b) => (a.spec.navOrder ?? 100) - (b.spec.navOrder ?? 100))
      .map(({ pluginId, spec }) => ({
        pluginId,
        id: spec.id,
        label: spec.label,
        ...(spec.i18n ? { i18n: spec.i18n } : {}),
        ...(spec.icon ? { icon: spec.icon } : {}),
        navOrder: spec.navOrder ?? 100,
        permission: spec.permission,
        primaryKey: spec.source.kind === "d1-table" ? (spec.source.primaryKey ?? "id") : "id",
        columns: spec.columns,
        filters: spec.filters ?? [],
        ...(spec.form
          ? {
              form: {
                create: spec.form.create !== false,
                edit: spec.form.edit !== false,
                delete: spec.form.delete !== false,
                fields: serializePluginConfigSchema(spec.form.fields) as unknown[],
              },
            }
          : {}),
        actions: (spec.actions ?? []).map((a) => ({
          id: a.id,
          label: a.label,
          ...(a.i18n ? { i18n: a.i18n } : {}),
          scope: a.scope,
          ...(a.tone ? { tone: a.tone } : {}),
          ...(a.confirm ? { confirm: a.confirm } : {}),
          ...(a.confirmI18n ? { confirmI18n: a.confirmI18n } : {}),
        })),
      }));
    return this.cachedManifest;
  }

  createRouter<TEnv extends { Bindings: object; Variables: object }>(options: {
    getDb: (c: Parameters<MiddlewareHandler<TEnv>>[0]) => EdgeD1Driver;
    requireAuth?: MiddlewareHandler<TEnv>;
    checkPermission?: (
      c: Parameters<MiddlewareHandler<TEnv>>[0],
      permission: string,
    ) => Promise<void> | void;
    onInvalidateTags?: (
      tags: readonly string[],
      c: Parameters<MiddlewareHandler<TEnv>>[0],
    ) => Promise<void> | void;
    protectedTables?: ReadonlySet<string>;
  }): Router<TEnv> {
    const app = new Router<TEnv>();
    if (options.requireAuth) app.use("*", options.requireAuth);

    const resolveEntry = async (
      c: Parameters<MiddlewareHandler<TEnv>>[0],
    ): Promise<RegisteredResource | null> => {
      const pluginId = c.req.param("pluginId");
      const resourceId = c.req.param("resourceId");
      const entry = this.resources.get(this.key(pluginId, resourceId));
      if (!entry) return null;
      if (options.checkPermission) await options.checkPermission(c, entry.spec.permission);
      return entry;
    };

    const emitInvalidate = async (
      tagsSpec: AdminResourceSpec["invalidateTags"] | ResourceActionSpec["invalidateTags"],
      arg: unknown,
      c: Parameters<MiddlewareHandler<TEnv>>[0],
    ) => {
      if (!tagsSpec || !options.onInvalidateTags) return;
      const tags = typeof tagsSpec === "function" ? tagsSpec(arg as never) : tagsSpec;
      if (tags.length > 0) await options.onInvalidateTags(tags, c);
    };

    const parseJsonObjectBody = async (
      c: Parameters<MiddlewareHandler<TEnv>>[0],
    ): Promise<Record<string, unknown> | null> => {
      try {
        const parsed = await c.req.json();
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        return parsed as Record<string, unknown>;
      } catch {
        return null;
      }
    };

    app.get("/manifest", (c) => c.json({ resources: this.getManifest() }));

    app.get("/:pluginId/:resourceId", async (c) => {
      const entry = await resolveEntry(c);
      if (!entry) return c.json({ error: "Resource not found" }, 404);
      const listQuery = parseResourceListQuery((k) => c.req.query(k), entry.spec.filters);
      const { page, pageSize } = listQuery;
      if (entry.spec.source.kind === "adapter") {
        return c.json({ ...(await entry.spec.source.list(listQuery)), page, pageSize });
      }
      const data = await queryD1ResourceList(
        options.getDb(c),
        entry.pluginId,
        entry.spec.source,
        entry.allowedSelectCols,
        entry.searchableCols,
        entry.allowedFilterCols,
        listQuery,
        options.protectedTables,
      );
      return c.json({ ...data, page, pageSize });
    });

    app.post("/:pluginId/:resourceId", async (c) => {
      const entry = await resolveEntry(c);
      if (!entry) return c.json({ error: "Resource not found" }, 404);
      if (entry.spec.form?.create === false) {
        return c.json({ error: "Create not supported" }, 405);
      }
      const rawBody = await parseJsonObjectBody(c);
      if (!rawBody) return c.json({ error: "Invalid JSON body" }, 400);
      const fields = entry.spec.form?.fields ?? [];
      let validated = rawBody;
      if (fields.length > 0) {
        const res = validatePluginConfig(fields, rawBody);
        if (!res.ok) return c.json({ error: res.issues.join("; ") }, 400);
        validated = res.value;
      }

      let created: Record<string, unknown>;
      if (entry.spec.source.kind === "adapter") {
        if (!entry.spec.source.create) return c.json({ error: "Create not supported" }, 405);
        created = await entry.spec.source.create(validated);
      } else {
        created = await insertD1ResourceRow(
          options.getDb(c),
          entry.pluginId,
          entry.spec.source,
          validated,
          entry.allowedWriteCols,
          options.protectedTables,
        );
      }
      await emitInvalidate(entry.spec.invalidateTags, created, c);
      return c.json({ item: created }, 201);
    });

    app.patch("/:pluginId/:resourceId/:rowId", async (c) => {
      const entry = await resolveEntry(c);
      if (!entry) return c.json({ error: "Resource not found" }, 404);
      if (entry.spec.form?.edit === false) {
        return c.json({ error: "Edit not supported" }, 405);
      }
      const rowId = c.req.param("rowId");
      const rawBody = await parseJsonObjectBody(c);
      if (!rawBody) return c.json({ error: "Invalid JSON body" }, 400);
      const allowedKeys = entry.allowedWriteCols;
      if (allowedKeys.size === 0) {
        return c.json({ error: "No writable fields configured" }, 400);
      }
      let filtered = filterAllowedBody(rawBody, allowedKeys);
      const fields = (entry.spec.form?.fields ?? []).filter((f) => Object.hasOwn(filtered, f.key));
      if (fields.length > 0) {
        const res = validatePluginConfig(fields, filtered);
        if (!res.ok) return c.json({ error: res.issues.join("; ") }, 400);
        filtered = res.value;
      }

      let updated: Record<string, unknown> | null;
      if (entry.spec.source.kind === "adapter") {
        if (!entry.spec.source.update) return c.json({ error: "Edit not supported" }, 405);
        updated = await entry.spec.source.update(rowId, filtered);
      } else {
        updated = await updateD1ResourceRow(
          options.getDb(c),
          entry.pluginId,
          entry.spec.source,
          rowId,
          filtered,
          allowedKeys,
          options.protectedTables,
        );
      }
      if (!updated) return c.json({ error: "Not found" }, 404);
      await emitInvalidate(entry.spec.invalidateTags, updated, c);
      return c.json({ item: updated });
    });

    app.delete("/:pluginId/:resourceId/:rowId", async (c) => {
      const entry = await resolveEntry(c);
      if (!entry) return c.json({ error: "Resource not found" }, 404);
      if (entry.spec.form?.delete === false) return c.json({ error: "Delete not supported" }, 405);
      const rowId = c.req.param("rowId");
      if (entry.spec.source.kind === "adapter") {
        if (!entry.spec.source.remove) return c.json({ error: "Delete not supported" }, 405);
        await entry.spec.source.remove(rowId);
      } else {
        const deleted = await deleteD1ResourceRow(
          options.getDb(c),
          entry.pluginId,
          entry.spec.source,
          rowId,
          options.protectedTables,
        );
        if (!deleted) return c.json({ error: "Not found" }, 404);
      }
      await emitInvalidate(entry.spec.invalidateTags, { id: rowId }, c);
      return c.json({ ok: true });
    });

    app.post("/:pluginId/:resourceId/actions/:actionId", async (c) => {
      const entry = await resolveEntry(c);
      if (!entry) return c.json({ error: "Resource not found" }, 404);
      const actionId = c.req.param("actionId");
      const action = entry.actionsById.get(actionId);
      if (!action) return c.json({ error: `Action "${actionId}" not found` }, 404);
      const body = await parseJsonObjectBody(c);
      if (!body) return c.json({ error: "Invalid JSON body" }, 400);
      const parsed = parseActionIds(body.ids, action.maxBatchIds);
      if (!parsed.ok) return c.json({ error: parsed.error }, 400);
      const { ids } = parsed;

      const result = await action.handler({ ids, db: options.getDb(c) });
      await emitInvalidate(action.invalidateTags ?? entry.spec.invalidateTags, ids, c);
      return c.json({ ok: true, ...(result ?? {}) });
    });

    return app;
  }
}

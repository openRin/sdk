import type { SchemaTargetKind, SchemaValue } from "./i18n-check-schema-ast.ts";
import type { DictionaryLayer, I18nCheckIssue } from "./i18n-check-types.ts";

const HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const LITERAL_PLACEHOLDERS = [
  /^https?:\/\//i,
  /^\/[^\s]*$/,
  /^[^@\s]+@[^@\s]+\.[^@\s]+$/,
  /^[^<>]+\s*<[^@\s]+@[^@\s]+\.[^@\s]+>$/,
  /^#[0-9a-fA-F]{3,8}$/,
  /^[0-9.,:+\-\s%]+$/,
  /^(?=.*[\d_./-])[^\s]+$/,
];

export interface SchemaAuditCtx {
  readonly file: string;
  readonly locales: readonly string[];
  readonly nonBaseLocales: readonly string[];
  readonly uiLayers: readonly DictionaryLayer[];
  readonly named: ReadonlyMap<string, SchemaValue>;
  readonly issues: I18nCheckIssue[];
  readonly seen: Set<string>;
}

function isLiteralPlaceholder(text: string): boolean {
  const s = text.trim();
  if (!s) return true;
  if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) return true;
  return LITERAL_PLACEHOLDERS.some((re) => re.test(s));
}

function isUnlocalizedOptionLiteral(label: string): boolean {
  const s = label.trim();
  if (!s) return true;
  if (HTTP_METHODS.has(s) && s === s.toUpperCase()) return true;
  return /^-?\d+(?:\.\d+)?(?:px|rem|em|%|ms|s|x)?$/i.test(s);
}

function resolveVal(
  val: SchemaValue | undefined,
  named: ReadonlyMap<string, SchemaValue>,
  depth = 0,
): SchemaValue | undefined {
  if (!val || depth > 4) return val;
  return val.kind === "ref" ? resolveVal(named.get(val.name), named, depth + 1) : val;
}

function strProp(obj: Extract<SchemaValue, { kind: "object" }>, key: string): string | null {
  const v = obj.props.get(key);
  return v?.kind === "string" && v.value.trim().length > 0 ? v.value.trim() : null;
}

function boolProp(obj: Extract<SchemaValue, { kind: "object" }>, key: string): boolean {
  const v = obj.props.get(key);
  return v?.kind === "boolean" && v.value === true;
}

function hasDictKeyAllLocales(
  uiLayers: readonly DictionaryLayer[],
  locales: readonly string[],
  key: string,
): boolean {
  return locales.every((loc) =>
    uiLayers.some((layer) => {
      const entry = layer.locales.get(loc)?.get(key);
      return Boolean(entry && entry.value.trim().length > 0);
    }),
  );
}

function readLocaleText(entry: SchemaValue | undefined, prop?: string): string | null {
  if (!entry) return null;
  if (!prop && entry.kind === "string" && entry.value.trim()) return entry.value.trim();
  return entry.kind === "object" ? strProp(entry, prop ?? "label") : null;
}

function pushIssue(
  ctx: SchemaAuditCtx,
  line: number,
  key: string,
  locale: string | undefined,
  message: string,
): void {
  ctx.issues.push({ category: "schema-i18n", file: ctx.file, line, key, locale, message });
}

function checkLocaleStrings(
  ctx: SchemaAuditCtx,
  mapVal: SchemaValue | undefined,
  line: number,
  key: string,
  subject: string,
  allowObjectLabel = false,
): void {
  const resolved = resolveVal(mapVal, ctx.named);
  const obj = resolved?.kind === "object" ? resolved : null;
  for (const loc of ctx.nonBaseLocales) {
    const entry = obj?.props.get(loc);
    const val = allowObjectLabel
      ? readLocaleText(entry)
      : entry?.kind === "string"
        ? entry.value.trim()
        : "";
    if (!val) pushIssue(ctx, line, key, loc, `${subject} is missing "${loc}" translation`);
  }
}

function checkMetaI18n(
  ctx: SchemaAuditCtx,
  obj: Extract<SchemaValue, { kind: "object" }>,
  kindLabel: string,
  id: string,
): void {
  const i18nVal = resolveVal(obj.props.get("i18n"), ctx.named);
  const i18nObj = i18nVal?.kind === "object" ? i18nVal : null;
  const hasName = strProp(obj, "name") !== null;
  const hasDesc = strProp(obj, "description") !== null;
  for (const loc of ctx.nonBaseLocales) {
    const locEntry = resolveVal(i18nObj?.props.get(loc), ctx.named);
    if (hasName && !readLocaleText(locEntry, "name")) {
      pushIssue(
        ctx,
        obj.line,
        `${id}.name`,
        loc,
        `${kindLabel} "${id}" is missing "${loc}" name translation`,
      );
    }
    if (hasDesc && !readLocaleText(locEntry, "description")) {
      pushIssue(
        ctx,
        obj.line,
        `${id}.description`,
        loc,
        `${kindLabel} "${id}" is missing "${loc}" description translation`,
      );
    }
  }
}

function auditOptions(
  ctx: SchemaAuditCtx,
  optionsVal: SchemaValue | undefined,
  fieldKey: string,
  themeFallback: boolean,
): void {
  const arr = resolveVal(optionsVal, ctx.named);
  if (arr?.kind !== "array") return;
  for (const item of arr.items) {
    const opt = resolveVal(item, ctx.named);
    if (opt?.kind !== "object") continue;
    const label = strProp(opt, "label");
    if (!label || boolProp(opt, "unlocalized") || isUnlocalizedOptionLiteral(label)) continue;
    const valStr = strProp(opt, "value") ?? label;
    if (
      themeFallback &&
      hasDictKeyAllLocales(ctx.uiLayers, ctx.locales, `adminThemes.opt_${valStr}`)
    )
      continue;
    checkLocaleStrings(
      ctx,
      opt.props.get("i18n"),
      opt.line,
      `${fieldKey}.options.${valStr}`,
      `Option "${valStr}" of field "${fieldKey}"`,
      true,
    );
  }
}

function auditThemeSettings(ctx: SchemaAuditCtx, val: SchemaValue | undefined): void {
  const arr = resolveVal(val, ctx.named);
  if (arr?.kind !== "array") return;
  const dedup = `theme-settings:${arr.line}`;
  if (ctx.seen.has(dedup)) return;
  ctx.seen.add(dedup);

  for (const item of arr.items) {
    const field = resolveVal(item, ctx.named);
    if (field?.kind !== "object") continue;
    const key = strProp(field, "key") ?? "unknown";
    const i18nVal = resolveVal(field.props.get("i18n"), ctx.named);
    const i18nObj = i18nVal?.kind === "object" ? i18nVal : null;

    if (
      strProp(field, "label") &&
      !hasDictKeyAllLocales(ctx.uiLayers, ctx.locales, `adminThemes.field_${key}`)
    ) {
      for (const loc of ctx.nonBaseLocales) {
        if (!readLocaleText(resolveVal(i18nObj?.props.get(loc), ctx.named), "label")) {
          pushIssue(
            ctx,
            field.line,
            `${key}.label`,
            loc,
            `Theme setting "${key}" is missing "${loc}" label translation`,
          );
        }
      }
    }
    if (
      strProp(field, "description") &&
      !hasDictKeyAllLocales(ctx.uiLayers, ctx.locales, `adminThemes.fieldDesc_${key}`)
    ) {
      for (const loc of ctx.nonBaseLocales) {
        if (!readLocaleText(resolveVal(i18nObj?.props.get(loc), ctx.named), "description")) {
          pushIssue(
            ctx,
            field.line,
            `${key}.description`,
            loc,
            `Theme setting "${key}" is missing "${loc}" description translation`,
          );
        }
      }
    }
    auditOptions(ctx, field.props.get("options"), key, true);
  }
}

function auditPluginConfig(ctx: SchemaAuditCtx, val: SchemaValue | undefined): void {
  const arr = resolveVal(val, ctx.named);
  if (arr?.kind !== "array") return;
  const dedup = `plugin-config:${arr.line}`;
  if (ctx.seen.has(dedup)) return;
  ctx.seen.add(dedup);

  for (const item of arr.items) {
    const field = resolveVal(item, ctx.named);
    if (field?.kind !== "object") continue;
    const key = strProp(field, "key") ?? "unknown";
    const i18nVal = resolveVal(field.props.get("i18n"), ctx.named);
    const i18nObj = i18nVal?.kind === "object" ? i18nVal : null;
    const hasLabel = strProp(field, "label") !== null;
    const hasDesc = strProp(field, "description") !== null;
    const placeholder = strProp(field, "placeholder");
    const anyLocPlaceholder =
      i18nObj !== null &&
      [...i18nObj.props.values()].some(
        (v) => readLocaleText(resolveVal(v, ctx.named), "placeholder") !== null,
      );
    const requirePlaceholder =
      placeholder !== null && (anyLocPlaceholder || !isLiteralPlaceholder(placeholder));

    for (const loc of ctx.nonBaseLocales) {
      const locEntry = resolveVal(i18nObj?.props.get(loc), ctx.named);
      if (hasLabel && !readLocaleText(locEntry, "label")) {
        pushIssue(
          ctx,
          field.line,
          `${key}.label`,
          loc,
          `Config field "${key}" is missing "${loc}" label translation`,
        );
      }
      if (hasDesc && !readLocaleText(locEntry, "description")) {
        pushIssue(
          ctx,
          field.line,
          `${key}.description`,
          loc,
          `Config field "${key}" is missing "${loc}" description translation`,
        );
      }
      if (requirePlaceholder && !readLocaleText(locEntry, "placeholder")) {
        pushIssue(
          ctx,
          field.line,
          `${key}.placeholder`,
          loc,
          `Config field "${key}" is missing "${loc}" placeholder translation`,
        );
      }
    }
    if (strProp(field, "type") === "group") auditPluginConfig(ctx, field.props.get("fields"));
    else auditOptions(ctx, field.props.get("options"), key, false);
  }
}

function auditAdminResource(ctx: SchemaAuditCtx, val: SchemaValue | undefined): void {
  const obj = resolveVal(val, ctx.named);
  if (obj?.kind !== "object") return;
  const dedup = `admin-resource:${obj.line}`;
  if (ctx.seen.has(dedup)) return;
  ctx.seen.add(dedup);

  const id = strProp(obj, "id") ?? "resource";
  if (strProp(obj, "label"))
    checkLocaleStrings(
      ctx,
      obj.props.get("i18n"),
      obj.line,
      `${id}.label`,
      `Resource "${id}" label`,
    );
  const cols = resolveVal(obj.props.get("columns"), ctx.named);
  if (cols?.kind === "array") {
    for (const c of cols.items) {
      const col = resolveVal(c, ctx.named);
      if (col?.kind !== "object") continue;
      const ck = strProp(col, "key") ?? "column";
      if (strProp(col, "label"))
        checkLocaleStrings(
          ctx,
          col.props.get("i18n"),
          col.line,
          `${id}.columns.${ck}`,
          `Resource "${id}" column "${ck}"`,
        );
      for (const prop of ["badgeLabels", "valueLabels"] as const) {
        const m = resolveVal(col.props.get(prop), ctx.named);
        if (m?.kind === "object") {
          for (const [vk, vv] of m.props) {
            const rv = resolveVal(vv, ctx.named);
            if (rv?.kind === "object")
              checkLocaleStrings(
                ctx,
                rv,
                rv.line,
                `${id}.columns.${ck}.${prop}.${vk}`,
                `Resource "${id}" column "${ck}" ${prop}["${vk}"]`,
              );
          }
        }
      }
    }
  }
  const filters = resolveVal(obj.props.get("filters"), ctx.named);
  if (filters?.kind === "array") {
    for (const f of filters.items) {
      const flt = resolveVal(f, ctx.named);
      if (flt?.kind !== "object") continue;
      const fk = strProp(flt, "key") ?? "filter";
      if (strProp(flt, "label"))
        checkLocaleStrings(
          ctx,
          flt.props.get("i18n"),
          flt.line,
          `${id}.filters.${fk}`,
          `Resource "${id}" filter "${fk}"`,
        );
      auditOptions(ctx, flt.props.get("options"), `${id}.filters.${fk}`, false);
    }
  }
  const actions = resolveVal(obj.props.get("actions"), ctx.named);
  if (actions?.kind === "array") {
    for (const a of actions.items) {
      const act = resolveVal(a, ctx.named);
      if (act?.kind !== "object") continue;
      const ak = strProp(act, "id") ?? "action";
      if (strProp(act, "label"))
        checkLocaleStrings(
          ctx,
          act.props.get("i18n"),
          act.line,
          `${id}.actions.${ak}`,
          `Resource "${id}" action "${ak}"`,
        );
      if (strProp(act, "confirm"))
        checkLocaleStrings(
          ctx,
          act.props.get("confirmI18n"),
          act.line,
          `${id}.actions.${ak}.confirm`,
          `Resource "${id}" action "${ak}" confirm`,
        );
    }
  }
  const form = resolveVal(obj.props.get("form"), ctx.named);
  if (form?.kind === "object") auditPluginConfig(ctx, form.props.get("fields"));
}

function auditNotificationEvent(ctx: SchemaAuditCtx, val: SchemaValue | undefined): void {
  const resolved = resolveVal(val, ctx.named);
  if (!resolved) return;
  if (resolved.kind === "array") {
    for (const item of resolved.items) auditNotificationEvent(ctx, item);
    return;
  }
  if (resolved.kind !== "object") return;
  const dedup = `notification-event:${resolved.line}`;
  if (ctx.seen.has(dedup)) return;
  ctx.seen.add(dedup);

  const id = strProp(resolved, "id") ?? "event";
  checkMetaI18n(ctx, resolved, "Notification event", id);
  const tpls = resolveVal(resolved.props.get("defaultTemplates"), ctx.named);
  if (tpls?.kind !== "object") {
    pushIssue(
      ctx,
      resolved.line,
      `${id}.defaultTemplates`,
      undefined,
      `Notification event "${id}" is missing "defaultTemplates" for [${ctx.locales.join(", ")}]`,
    );
    return;
  }
  for (const loc of ctx.locales) {
    const entry = resolveVal(tpls.props.get(loc), ctx.named);
    if (entry?.kind !== "object" || !strProp(entry, "subject") || !strProp(entry, "body")) {
      pushIssue(
        ctx,
        tpls.line,
        `${id}.defaultTemplates.${loc}`,
        loc,
        `Notification event "${id}" is missing "${loc}" defaultTemplates subject/body`,
      );
    }
  }
}

export function auditSchemaTarget(
  ctx: SchemaAuditCtx,
  kind: SchemaTargetKind,
  val: SchemaValue,
): void {
  if (kind === "theme-settings") {
    auditThemeSettings(ctx, val);
    return;
  }
  if (kind === "plugin-config") {
    auditPluginConfig(ctx, val);
    return;
  }
  if (kind === "admin-resource") {
    auditAdminResource(ctx, val);
    return;
  }
  if (kind === "notification-event") {
    auditNotificationEvent(ctx, val);
    return;
  }
  const resolved = resolveVal(val, ctx.named);
  if (!resolved) return;
  if (resolved.kind === "array") {
    for (const item of resolved.items) auditSchemaTarget(ctx, kind, item);
    return;
  }
  if (resolved.kind !== "object") return;
  const dedup = `${kind}:${resolved.line}`;
  if (ctx.seen.has(dedup)) return;
  ctx.seen.add(dedup);

  const id = strProp(resolved, "id") ?? kind;
  if (kind === "theme-meta") {
    checkMetaI18n(ctx, resolved, "Theme", id);
    auditThemeSettings(ctx, resolved.props.get("settingsSchema"));
  } else if (kind === "notification-provider") {
    checkMetaI18n(ctx, resolved, "Notification provider", id);
    auditPluginConfig(ctx, resolved.props.get("configSchema"));
  }
}

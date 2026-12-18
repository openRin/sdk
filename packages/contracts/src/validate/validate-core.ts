export interface IssuePathItem {
  key: string | number;
}

export interface ValidationIssue {
  path?: IssuePathItem[];
  message: string;
  expected?: string;
  received?: string;
}

export type SafeParseResult<T> =
  | { success: true; output: T; issues?: undefined }
  | { success: false; output?: undefined; issues: ValidationIssue[] };

export interface Schema<TIn = unknown, TOut = TIn> {
  readonly _in?: TIn;
  readonly _out?: TOut;
  _parse(input: unknown, path: IssuePathItem[]): SafeParseResult<TOut>;
}

export interface OptionalSchema<TIn = unknown, TOut = TIn, THasDefault extends boolean = boolean>
  extends Schema<TIn | undefined, THasDefault extends true ? TOut : TOut | undefined> {
  readonly _optional: true;
  readonly _hasDefault: THasDefault;
  readonly _default?: unknown;
}

export type InferInput<S extends Schema<any, any>> = S extends Schema<infer I, any> ? I : never;
export type InferOutput<S extends Schema<any, any>> = S extends Schema<any, infer O> ? O : never;

type OptionalInputKeys<S extends Record<string, Schema<any, any>>> = {
  [K in keyof S]: S[K] extends OptionalSchema<any, any, any> ? K : never;
}[keyof S];

type OptionalOutputKeys<S extends Record<string, Schema<any, any>>> = {
  [K in keyof S]: S[K] extends OptionalSchema<any, any, false> ? K : never;
}[keyof S];

type Prettify<T> = { [K in keyof T]: T[K] } & {};

type ObjectInput<S extends Record<string, Schema<any, any>>> = Prettify<
  { [K in Exclude<keyof S, OptionalInputKeys<S>>]: InferInput<S[K]> } & {
    [K in OptionalInputKeys<S>]?: InferInput<S[K]>;
  }
>;

type ObjectOutput<S extends Record<string, Schema<any, any>>> = Prettify<
  { [K in Exclude<keyof S, OptionalOutputKeys<S>>]: InferOutput<S[K]> } & {
    [K in OptionalOutputKeys<S>]?: InferOutput<S[K]>;
  }
>;

export type Action<TIn, TOut = TIn> = (
  value: TIn,
  path: IssuePathItem[],
) => { ok: true; value: TOut } | { ok: false; issue: ValidationIssue };

export function cloneDefault(val: unknown): unknown {
  if (typeof val === "function") return (val as () => unknown)();
  if (Array.isArray(val)) return [...val];
  if (val && typeof val === "object") return { ...val };
  return val;
}

export function fail(
  message: string,
  path: IssuePathItem[],
  expected?: string,
  received?: string,
): { success: false; issues: ValidationIssue[] } {
  return {
    success: false,
    issues: [{ path: path.length > 0 ? path.slice() : undefined, message, expected, received }],
  };
}

export function make<TIn, TOut>(
  _parse: (input: unknown, path: IssuePathItem[]) => SafeParseResult<TOut>,
): Schema<TIn, TOut> {
  return { _parse };
}

export function string(message = "Expected string"): Schema<string> {
  return make((input, path) =>
    typeof input === "string"
      ? { success: true, output: input }
      : fail(message, path, "string", typeof input),
  );
}

export function number(message = "Expected number"): Schema<number> {
  return make((input, path) =>
    typeof input === "number" && Number.isFinite(input)
      ? { success: true, output: input }
      : fail(message, path, "number", typeof input),
  );
}

export function boolean(message = "Expected boolean"): Schema<boolean> {
  return make((input, path) =>
    typeof input === "boolean"
      ? { success: true, output: input }
      : fail(message, path, "boolean", typeof input),
  );
}

export function unknown(): Schema<unknown> {
  return make((input) => ({ success: true, output: input }));
}

export function literal<const T extends string | number | boolean>(
  value: T,
  message = `Expected ${JSON.stringify(value)}`,
): Schema<T> {
  return make((input, path) =>
    input === value ? { success: true, output: value } : fail(message, path, String(value)),
  );
}

export function picklist<const T extends readonly string[]>(
  options: T,
  message = `Expected one of: ${options.join(", ")}`,
): Schema<T[number]> {
  const set = new Set<string>(options);
  return make((input, path) =>
    typeof input === "string" && set.has(input)
      ? { success: true, output: input as T[number] }
      : fail(message, path, options.join(" | "), String(input)),
  );
}

export function union<const T extends readonly Schema<any, any>[]>(
  options: T,
  message = "Invalid union value",
): Schema<InferInput<T[number]>, InferOutput<T[number]>> {
  return make((input, path) => {
    for (const schema of options) {
      const res = schema._parse(input, path);
      if (res.success) return res;
    }
    return fail(message, path);
  });
}

export function array<S extends Schema<any, any>>(
  item: S,
  message = "Expected array",
): Schema<InferInput<S>[], InferOutput<S>[]> {
  return make((input, path) => {
    if (!Array.isArray(input)) return fail(message, path, "array", typeof input);
    const out: InferOutput<S>[] = [];
    for (let i = 0; i < input.length; i++) {
      path.push({ key: i });
      const res = item._parse(input[i], path);
      path.pop();
      if (!res.success) return res;
      out.push(res.output);
    }
    return { success: true, output: out };
  });
}

export function record<K extends Schema<string, string>, V extends Schema<any, any>>(
  keySchema: K,
  valueSchema: V,
  message = "Expected object",
): Schema<Record<InferInput<K>, InferInput<V>>, Record<InferOutput<K>, InferOutput<V>>> {
  return make((input, path) => {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return fail(message, path, "object", typeof input);
    }
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(input)) {
      path.push({ key: k });
      const kr = keySchema._parse(k, path);
      if (!kr.success) {
        path.pop();
        return kr;
      }
      const vr = valueSchema._parse(val, path);
      path.pop();
      if (!vr.success) return vr;
      if (kr.output === "__proto__") {
        Object.defineProperty(out, kr.output, {
          value: vr.output,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        out[kr.output] = vr.output;
      }
    }
    return { success: true, output: out as Record<InferOutput<K>, InferOutput<V>> };
  });
}

export function object<S extends Record<string, Schema<any, any>>>(
  shape: S,
  message = "Expected object",
): Schema<ObjectInput<S>, ObjectOutput<S>> {
  return make((input, path) => {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return fail(message, path, "object", typeof input);
    }
    const src = input as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, schema] of Object.entries(shape)) {
      const hasOwn = Object.hasOwn(src, k);
      const rawVal = hasOwn ? src[k] : undefined;
      const opt = schema as OptionalSchema<any, any, boolean>;
      if (rawVal === undefined && opt._optional) {
        if (opt._hasDefault) {
          out[k] = cloneDefault(opt._default);
        }
        continue;
      }
      path.push({ key: k });
      const res = schema._parse(rawVal, path);
      path.pop();
      if (!res.success) return res;
      if (res.output !== undefined || hasOwn) {
        out[k] = res.output;
      }
    }
    return { success: true, output: out as ObjectOutput<S> };
  });
}

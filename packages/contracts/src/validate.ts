import {
  type Action,
  array,
  boolean,
  cloneDefault,
  fail,
  type InferInput,
  type InferOutput,
  type IssuePathItem,
  literal,
  make,
  number,
  type OptionalSchema,
  object,
  picklist,
  record,
  type SafeParseResult,
  type Schema,
  string,
  union,
  unknown,
  type ValidationIssue,
} from "./validate/validate-core.ts";

export * from "./validate/validate-core.ts";

export function optional<S extends Schema<any, any>>(
  schema: S,
): OptionalSchema<InferInput<S>, InferOutput<S>, false>;
export function optional<S extends Schema<any, any>>(
  schema: S,
  defaultValue: InferOutput<S> | (() => InferOutput<S>),
): OptionalSchema<InferInput<S>, InferOutput<S>, true>;
export function optional<S extends Schema<any, any>>(
  schema: S,
  ...rest: unknown[]
): OptionalSchema<InferInput<S>, InferOutput<S>, boolean> {
  const hasDefault = rest.length > 0;
  const defaultValue = rest[0];
  return {
    _optional: true,
    _hasDefault: hasDefault,
    _default: defaultValue,
    _parse(input, path) {
      if (input === undefined) {
        if (hasDefault) {
          return { success: true, output: cloneDefault(defaultValue) as InferOutput<S> };
        }
        return { success: true, output: undefined as InferOutput<S> };
      }
      return schema._parse(input, path);
    },
  };
}

export function nullable<S extends Schema<any, any>>(
  schema: S,
): Schema<InferInput<S> | null, InferOutput<S> | null> {
  return make((input, path) =>
    input === null ? { success: true, output: null } : schema._parse(input, path),
  );
}

type PipeStep<TIn, TOut> = Action<TIn, TOut> | Schema<TIn, TOut>;

export function pipe<A, B>(s: Schema<A, B>): Schema<A, B>;
export function pipe<A, B, C>(s: Schema<A, B>, a1: PipeStep<B, C>): Schema<A, C>;
export function pipe<A, B, C, D>(
  s: Schema<A, B>,
  a1: PipeStep<B, C>,
  a2: PipeStep<C, D>,
): Schema<A, D>;
export function pipe<A, B, C, D, E>(
  s: Schema<A, B>,
  a1: PipeStep<B, C>,
  a2: PipeStep<C, D>,
  a3: PipeStep<D, E>,
): Schema<A, E>;
export function pipe<A, B, C, D, E, F>(
  s: Schema<A, B>,
  a1: PipeStep<B, C>,
  a2: PipeStep<C, D>,
  a3: PipeStep<D, E>,
  a4: PipeStep<E, F>,
): Schema<A, F>;
export function pipe<A, B, C, D, E, F, G>(
  s: Schema<A, B>,
  a1: PipeStep<B, C>,
  a2: PipeStep<C, D>,
  a3: PipeStep<D, E>,
  a4: PipeStep<E, F>,
  a5: PipeStep<F, G>,
): Schema<A, G>;
export function pipe(s: Schema<any, any>, ...actions: PipeStep<any, any>[]): Schema<any, any> {
  return make((input, path) => {
    const base = s._parse(input, path);
    if (!base.success) return base;
    let current = base.output;
    for (const act of actions) {
      if (typeof act === "function") {
        const next = act(current, path);
        if (!next.ok) return { success: false, issues: [next.issue] };
        current = next.value;
      } else {
        const next = act._parse(current, path);
        if (!next.success) return next;
        current = next.output;
      }
    }
    return { success: true, output: current };
  });
}

function actionFail(message: string, path: IssuePathItem[]): { ok: false; issue: ValidationIssue } {
  return { ok: false, issue: { path: path.length > 0 ? path.slice() : undefined, message } };
}

export const trim = (): Action<string> => (val) => ({ ok: true, value: val.trim() });

export const minLength =
  <T extends string | readonly unknown[]>(
    n: number,
    message = `Minimum length is ${n}`,
  ): Action<T> =>
  (val, path) =>
    val.length >= n ? { ok: true, value: val } : actionFail(message, path);

export const maxLength =
  <T extends string | readonly unknown[]>(
    n: number,
    message = `Maximum length is ${n}`,
  ): Action<T> =>
  (val, path) =>
    val.length <= n ? { ok: true, value: val } : actionFail(message, path);

export const regex =
  (pattern: RegExp, message = "Invalid format"): Action<string> =>
  (val, path) =>
    pattern.test(val) ? { ok: true, value: val } : actionFail(message, path);

const EMAIL_RE = /^[\w+-]+(?:\.[\w+-]+)*@[\da-zA-Z]+(?:[.-][\da-zA-Z]+)*\.[a-zA-Z]{2,}$/;
export const email = (message = "Invalid email"): Action<string> => regex(EMAIL_RE, message);

export const url =
  (message = "Invalid URL"): Action<string> =>
  (val, path) => {
    try {
      const parsed = new URL(val);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return actionFail(message, path);
      }
      return { ok: true, value: val };
    } catch {
      return actionFail(message, path);
    }
  };

export const integer =
  (message = "Expected integer"): Action<number> =>
  (val, path) =>
    Number.isInteger(val) ? { ok: true, value: val } : actionFail(message, path);

export const minValue =
  (n: number, message = `Minimum value is ${n}`): Action<number> =>
  (val, path) =>
    val >= n ? { ok: true, value: val } : actionFail(message, path);

export const maxValue =
  (n: number, message = `Maximum value is ${n}`): Action<number> =>
  (val, path) =>
    val <= n ? { ok: true, value: val } : actionFail(message, path);

export const check =
  <T>(fn: (val: T) => boolean, message = "Validation failed"): Action<T> =>
  (val, path) =>
    fn(val) ? { ok: true, value: val } : actionFail(message, path);

export const transform =
  <TIn, TOut>(fn: (val: TIn) => TOut): Action<TIn, TOut> =>
  (val) => ({ ok: true, value: fn(val) });

export function safeParse<S extends Schema<any, any>>(
  schema: S,
  input: unknown,
): SafeParseResult<InferOutput<S>> {
  return schema._parse(input, []);
}

export function parse<S extends Schema<any, any>>(schema: S, input: unknown): InferOutput<S> {
  const res = schema._parse(input, []);
  if (!res.success) {
    throw new Error(res.issues[0]?.message ?? "Validation error");
  }
  return res.output;
}

export const v = {
  string,
  number,
  boolean,
  unknown,
  literal,
  picklist,
  union,
  array,
  record,
  object,
  optional,
  nullable,
  pipe,
  trim,
  minLength,
  maxLength,
  regex,
  email,
  url,
  integer,
  minValue,
  maxValue,
  check,
  transform,
  safeParse,
  parse,
};

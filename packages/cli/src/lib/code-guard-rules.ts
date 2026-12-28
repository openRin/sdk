export type CodeGuardRuleId =
  | "no-wait-until"
  | "no-node-api-in-worker"
  | "no-island-inner-html"
  | "no-password-name-attr"
  | "no-svg-html-sanitizer"
  | "no-empty-catch"
  | "no-dummy-rate-limit-env"
  | "no-in-memory-rate-limit"
  | "no-bare-ui-style-import"
  | "no-tailwind-import"
  | "no-mjs-files"
  | "no-password-hash-null-fallback";

export interface CodeGuardViolation {
  readonly file: string;
  readonly line: number;
  readonly rule: CodeGuardRuleId;
  readonly snippet: string;
  readonly message: string;
}

export interface CodeGuardResult {
  readonly ok: boolean;
  readonly scannedFiles: number;
  readonly violations: readonly CodeGuardViolation[];
}

export interface PatternGuardRule {
  readonly id: CodeGuardRuleId;
  readonly regex: RegExp;
  readonly mode: "keep-strings" | "strip-strings" | "keep-comments-strip-strings";
  readonly allowOptOut: boolean;
  readonly appliesTo?: (normalizedFile: string) => boolean;
  readonly message: string;
}

export const NON_SUPPRESSIBLE_RULES: ReadonlySet<CodeGuardRuleId> = new Set([
  "no-password-name-attr",
  "no-in-memory-rate-limit",
  "no-bare-ui-style-import",
  "no-tailwind-import",
  "no-mjs-files",
  "no-password-hash-null-fallback",
]);

const NODE_FORBIDDEN_SPEC =
  "(?:node:(?:fs|child_process|os|net|tls|http|https|worker_threads|dgram|cluster)(?:/[^\"']+)?|bun:sqlite)";

const ISLAND_FILE_RE = /(?:^|\/)island[^/]*\.(?:ts|js)$|\/islands\/[^/]+\.(?:ts|js)$/;

export const CODE_PATTERN_RULES: readonly PatternGuardRule[] = [
  {
    id: "no-wait-until",
    regex: /\bwaitUntil\s*\(/g,
    mode: "strip-strings",
    allowOptOut: true,
    message:
      "waitUntil() is banned in production code; enqueue async work via Cloudflare Queue TASK_QUEUE (max_batch_size: 1).",
  },
  {
    id: "no-password-hash-null-fallback",
    regex: /\bNULL\s+AS\s+password_hash\b/gi,
    mode: "keep-strings",
    allowOptOut: false,
    message:
      "Fail-open `NULL AS password_hash` SQL fallbacks can leak password-protected content on DB errors; query password_hash directly or fail closed.",
  },
  {
    id: "no-node-api-in-worker",
    regex: new RegExp(
      `\\bfrom\\s+["']${NODE_FORBIDDEN_SPEC}["']|\\bimport\\s*\\(\\s*["']${NODE_FORBIDDEN_SPEC}["']\\s*\\)`,
      "g",
    ),
    mode: "keep-strings",
    allowOptOut: true,
    message:
      "Node-only APIs and bun:sqlite are forbidden in Worker runtime code; use Workers-native APIs or move to CLI/scripts/tests.",
  },
  {
    id: "no-island-inner-html",
    regex: /\.(?:innerHTML|outerHTML)\b|\binsertAdjacentHTML\s*\(/g,
    mode: "strip-strings",
    allowOptOut: true,
    appliesTo: (file) => ISLAND_FILE_RE.test(file),
    message:
      "Island scripts must avoid innerHTML/outerHTML/insertAdjacentHTML; build DOM nodes via createElement/textContent or annotate sanitized HTML explicitly.",
  },
  {
    id: "no-password-name-attr",
    regex: /\bname\s*=\s*["']password["']/gi,
    mode: "keep-strings",
    allowOptOut: false,
    message:
      'Never set name="password" on JS-hydrated inputs (prevents pre-hydration GET ?password=... leaks).',
  },
  {
    id: "no-svg-html-sanitizer",
    regex: /\bsanitizeRenderedHtml\s*\([^)]*svg/gi,
    mode: "strip-strings",
    allowOptOut: true,
    message:
      "Never pass SVG content through sanitizeRenderedHtml(); use sanitizeSvg() from @openrin/markdown/edge.",
  },
  {
    id: "no-empty-catch",
    regex: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g,
    mode: "keep-comments-strip-strings",
    allowOptOut: true,
    message:
      "Unexplained empty catch blocks swallow failures silently; log/handle/rethrow, or explain intentional suppression inside catch { // reason } or via // allow-guard:no-empty-catch: <reason>.",
  },
  {
    id: "no-dummy-rate-limit-env",
    regex: /\b(?:check|enforce|apply)?[Rr]ateLimit\w*\s*\(\s*\{\s*\}/g,
    mode: "strip-strings",
    allowOptOut: true,
    message: "Always pass the real c.env binding to rate limiters — never pass a dummy {} object.",
  },
  {
    id: "no-in-memory-rate-limit",
    regex:
      /\b(?:const|let|var)\s+\w*(?:rate[_-]?limit|rate[_-]?window|throttle|cooldown|limiter)\w*\s*(?::[^=]+)?=\s*new\s+(?:Map|Set)\b|\bfunction\s+\w*(?:local|memory|inMemory)\w*(?:RateLimit|Cooldown|Throttle)\w*\s*\(/gi,
    mode: "strip-strings",
    allowOptOut: false,
    message:
      "In-memory rate limiting is ineffective in ephemeral Cloudflare Workers isolates (and D1 rate limiting causes read/write amplification); use Cloudflare's native RATE_LIMITER binding via checkRateLimit(c.env, ...) instead.",
  },
];

export const TAILWIND_IMPORT_RE = /@import\s+["']tailwindcss["']/gi;

function blankKeepingNewlines(slice: string): string {
  return slice.replace(/[^\n]/g, " ");
}

/**
 * Strip `//` and `/* *\/` comments while keeping string/template literals intact
 * and preserving exact line numbers and column positions.
 */
export function stripCommentsKeepStrings(source: string): string {
  return scanSource(source, { stripComments: true, stripStrings: false });
}

/**
 * Strip comments AND string/template literal bodies while preserving exact line
 * numbers and column positions (prevents false positives on inline <script> strings).
 */
export function stripCommentsAndStrings(source: string): string {
  return scanSource(source, { stripComments: true, stripStrings: true });
}

/**
 * Strip string/template literal bodies while preserving comments so rules like
 * `no-empty-catch` treat `catch { // reason }` as intentionally documented.
 */
export function stripStringsKeepComments(source: string): string {
  return scanSource(source, { stripComments: false, stripStrings: true });
}

function scanSource(
  source: string,
  opts: { stripComments: boolean; stripStrings: boolean },
): string {
  let out = "";
  const len = source.length;
  for (let i = 0; i < len; i += 1) {
    const ch = source[i]!;
    const next = source[i + 1] ?? "";

    // Line comment
    if (ch === "/" && next === "/") {
      const nl = source.indexOf("\n", i + 2);
      const end = nl === -1 ? len : nl;
      const slice = source.slice(i, end);
      out += opts.stripComments ? blankKeepingNewlines(slice) : slice;
      i = end - 1;
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      const close = source.indexOf("*/", i + 2);
      const end = close === -1 ? len : close + 2;
      const slice = source.slice(i, end);
      out += opts.stripComments ? blankKeepingNewlines(slice) : slice;
      i = end - 1;
      continue;
    }

    // Quoted string or template literal
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        const sc = source[j]!;
        if (sc === "\\") {
          j += 2;
          continue;
        }
        if (sc === quote) {
          j += 1;
          break;
        }
        if (quote !== "`" && sc === "\n") break;
        j += 1;
      }
      const literal = source.slice(i, j);
      if (opts.stripStrings) {
        out +=
          quote +
          blankKeepingNewlines(
            literal.slice(1, literal.endsWith(quote) && literal.length > 1 ? -1 : literal.length),
          ) +
          (literal.length > 1 && literal.endsWith(quote) ? quote : "");
      } else {
        out += literal;
      }
      i = j - 1;
      continue;
    }

    out += ch;
  }
  return out;
}

export function stripCssComments(source: string): string {
  return source.replace(
    /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\n]*/g,
    (match) =>
      match.startsWith("/*") || match.startsWith("//") ? blankKeepingNewlines(match) : match,
  );
}

export function hasAllowGuardComment(
  lines: readonly string[],
  line: number,
  ruleId: CodeGuardRuleId,
): boolean {
  if (NON_SUPPRESSIBLE_RULES.has(ruleId)) return false;
  const escaped = ruleId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const allowRe = new RegExp(
    `(?:\\/\\/\\s*allow-guard\\s*:\\s*${escaped}\\s*:\\s*([^\\s].*)|\\/\\*\\s*allow-guard\\s*:\\s*${escaped}\\s*:\\s*([^\\s*][\\s\\S]*?)\\*\\/)`,
    "i",
  );
  const current = lines[line - 1] ?? "";
  if (allowRe.test(current)) return true;
  for (let idx = line - 2; idx >= 0; idx -= 1) {
    const prev = lines[idx]!.trim();
    if (prev) return allowRe.test(prev);
  }
  return false;
}

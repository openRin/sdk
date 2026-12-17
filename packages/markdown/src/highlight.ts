import {
  escapeAttr,
  escapeCodeHtml,
  hasNextNonSpaceChar,
  highlightCss,
  highlightData,
  highlightDiff,
  highlightMarkup,
  highlightShell,
  span,
  tokenizeByPattern,
} from "./highlight-langs.ts";

const GENERAL_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "def",
  "default",
  "defer",
  "delete",
  "do",
  "elif",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "fn",
  "for",
  "from",
  "func",
  "function",
  "go",
  "if",
  "impl",
  "import",
  "in",
  "interface",
  "is",
  "lambda",
  "let",
  "loop",
  "match",
  "mod",
  "mut",
  "new",
  "nil",
  "none",
  "not",
  "null",
  "or",
  "package",
  "pass",
  "private",
  "pub",
  "public",
  "raise",
  "return",
  "select",
  "self",
  "static",
  "struct",
  "super",
  "switch",
  "this",
  "throw",
  "trait",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "use",
  "var",
  "void",
  "where",
  "while",
  "with",
  "yield",
]);

const SQL_KEYWORDS = new Set([
  "SELECT",
  "FROM",
  "WHERE",
  "INSERT",
  "INTO",
  "VALUES",
  "UPDATE",
  "SET",
  "DELETE",
  "CREATE",
  "TABLE",
  "INDEX",
  "JOIN",
  "LEFT",
  "INNER",
  "ON",
  "AND",
  "OR",
  "ORDER",
  "BY",
  "LIMIT",
]);

const GENERAL_HASH_RE =
  /#[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b0[xX][0-9a-fA-F_]+\b|\b\d+(?:\.\d+)?\b|\b[A-Z][A-Za-z0-9_]*\b|\b[a-zA-Z_$][\w$]*(?=\s*\()|\b[a-zA-Z_$][\w$]*\b/g;
const GENERAL_DASH_RE =
  /--[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b0[xX][0-9a-fA-F_]+\b|\b\d+(?:\.\d+)?\b|\b[A-Z][A-Za-z0-9_]*\b|\b[a-zA-Z_$][\w$]*(?=\s*\()|\b[a-zA-Z_$][\w$]*\b/g;
const GENERAL_SLASH_RE =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b0[xX][0-9a-fA-F_]+\b|\b\d+(?:\.\d+)?\b|\b[A-Z][A-Za-z0-9_]*\b|\b[a-zA-Z_$][\w$]*(?=\s*\()|\b[a-zA-Z_$][\w$]*\b/g;

function highlightGeneral(code: string, lang: string): string {
  const hashComment =
    lang === "python" ||
    lang === "py" ||
    lang === "ruby" ||
    lang === "rb" ||
    lang === "nix" ||
    lang === "r";
  const dashComment = lang === "sql" || lang === "lua";
  const isSql = lang === "sql";
  const re = hashComment ? GENERAL_HASH_RE : dashComment ? GENERAL_DASH_RE : GENERAL_SLASH_RE;
  re.lastIndex = 0;

  return tokenizeByPattern(code, re, (m) => {
    const tok = m[0];
    if (
      tok.startsWith("//") ||
      tok.startsWith("/*") ||
      (hashComment && tok.startsWith("#")) ||
      (dashComment && tok.startsWith("--"))
    ) {
      return "comment";
    }
    if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) return "string";
    if (/^\d/.test(tok)) return "number";
    if (GENERAL_KEYWORDS.has(tok) || (isSql && SQL_KEYWORDS.has(tok.toUpperCase()))) {
      return "keyword";
    }
    if (/^[A-Z]/.test(tok)) return "type";
    if (hasNextNonSpaceChar(code, (m.index ?? 0) + tok.length, 40)) return "fn";
    return "";
  });
}

function highlightMarkdown(code: string): string {
  const re = /^(#{1,6}\s+[^\n]*)|`[^`\n]+`|\[[^\]]+\]\([^)]+\)|^(?:[-*+]\s+|\d+\.\s+)/gm;
  return tokenizeByPattern(code, re, (m) => {
    const tok = m[0];
    if (tok.startsWith("#")) return "keyword";
    if (tok.startsWith("`")) return "string";
    if (tok.startsWith("[")) return "fn";
    return "attr";
  });
}

/**
 * Zero-dependency edge-safe syntax highlighter producing `.rin-code` blocks
 * with `.rin-tok-*` spans that pass `sanitizeRenderedHtml`.
 */
export function highlightCodeEdge(code: string, rawLang = ""): string {
  const lang = escapeAttr(rawLang.trim().toLowerCase());
  let body: string;

  if (!lang || lang === "text" || lang === "plaintext" || lang === "txt") {
    body = escapeCodeHtml(code);
  } else if (lang === "diff" || lang === "patch") {
    body = highlightDiff(code);
  } else if (lang === "markdown" || lang === "md") {
    body = highlightMarkdown(code);
  } else if (
    lang === "html" ||
    lang === "xml" ||
    lang === "svg" ||
    lang === "vue" ||
    lang === "astro"
  ) {
    body = highlightMarkup(code);
  } else if (lang === "css" || lang === "less" || lang === "scss") {
    body = highlightCss(code);
  } else if (
    lang === "json" ||
    lang === "jsonc" ||
    lang === "yaml" ||
    lang === "yml" ||
    lang === "toml" ||
    lang === "ini" ||
    lang === "env" ||
    lang === "dotenv"
  ) {
    body = highlightData(code);
  } else if (
    lang === "bash" ||
    lang === "sh" ||
    lang === "shell" ||
    lang === "shellscript" ||
    lang === "zsh" ||
    lang === "powershell" ||
    lang === "ps1" ||
    lang === "pwsh"
  ) {
    body = highlightShell(code);
  } else {
    body = highlightGeneral(code, lang);
  }

  return `<pre class="rin-code" data-language="${lang}"><code class="language-${lang}">${body}</code></pre>`;
}

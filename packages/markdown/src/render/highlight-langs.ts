export function escapeCodeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function escapeAttr(value: string): string {
  return value.replace(/[^a-z0-9_-]/gi, "") || "text";
}

export function span(cls: string, raw: string): string {
  return `<span class="rin-tok-${cls}">${escapeCodeHtml(raw)}</span>`;
}

export function tokenizeByPattern(
  code: string,
  re: RegExp,
  classify: (m: RegExpExecArray) => string,
): string {
  let out = "";
  let last = 0;
  for (const m of code.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) {
      out += escapeCodeHtml(code.slice(last, idx));
    }
    const cls = classify(m as RegExpExecArray);
    out += cls ? span(cls, m[0]) : escapeCodeHtml(m[0]);
    last = idx + m[0].length;
  }
  if (last < code.length) {
    out += escapeCodeHtml(code.slice(last));
  }
  return out;
}

export function highlightDiff(code: string): string {
  return code
    .split("\n")
    .map((line) => {
      if (line.startsWith("+++") || line.startsWith("---")) return span("keyword", line);
      if (line.startsWith("@@")) return span("type", line);
      if (line.startsWith("+")) return span("added", line);
      if (line.startsWith("-")) return span("deleted", line);
      return escapeCodeHtml(line);
    })
    .join("\n");
}

export function highlightMarkup(code: string): string {
  const re = /<!--[\s\S]*?-->|<\/?[a-zA-Z][\w:-]*|\/?>|[a-zA-Z_:][\w:.-]*|"[^"]*"|'[^']*'/g;
  return tokenizeByPattern(code, re, (m) => {
    const tok = m[0];
    if (tok.startsWith("<!--")) return "comment";
    if (tok.startsWith("<") || tok === ">" || tok === "/>") return "tag";
    if (tok.startsWith('"') || tok.startsWith("'")) return "string";
    if (hasNextNonSpaceChar(code, (m.index ?? 0) + tok.length, 61)) return "attr";
    return "";
  });
}

export function highlightCss(code: string): string {
  const re =
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@[a-z-]+|#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|s|ms|deg|fr)?\b|[a-z-]+(?=\s*:)/gi;
  return tokenizeByPattern(code, re, (m) => {
    const tok = m[0];
    if (tok.startsWith("/*") || tok.startsWith("//")) return "comment";
    if (tok.startsWith('"') || tok.startsWith("'")) return "string";
    if (tok.startsWith("@")) return "keyword";
    if (tok.startsWith("#") || /^\d/.test(tok)) return "number";
    return "attr";
  });
}

export function hasNextNonSpaceChar(code: string, from: number, charCode: number): boolean {
  const len = code.length;
  for (let i = from; i < len; i++) {
    const ch = code.charCodeAt(i);
    if (ch > 32) return ch === charCode;
  }
  return false;
}

export function highlightData(code: string): string {
  const re =
    /#[^\n]*|"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|^[a-zA-Z0-9_.-]+(?=\s*[:=])/gm;
  return tokenizeByPattern(code, re, (m) => {
    const tok = m[0];
    if (tok.startsWith("#")) return "comment";
    if (tok.startsWith('"') || tok.startsWith("'")) {
      return hasNextNonSpaceChar(code, (m.index ?? 0) + tok.length, 58) ? "attr" : "string";
    }
    if (tok === "true" || tok === "false" || tok === "null") return "keyword";
    if (/^-?\d/.test(tok)) return "number";
    return "attr";
  });
}

export function highlightShell(code: string): string {
  const re =
    /#[^\n]*|"(?:\\.|[^"\\])*"|'[^']*'|\$\{?[\w@*#?]+\}?|\s--?[a-zA-Z0-9-]+|\b(?:if|then|else|elif|fi|for|in|do|done|while|case|esac|function|return|export|local|readonly|set|unset|exit|echo|cd|bun|npm|npx|git|curl)\b/g;
  return tokenizeByPattern(code, re, (m) => {
    const tok = m[0];
    if (tok.startsWith("#")) return "comment";
    if (tok.startsWith('"') || tok.startsWith("'")) return "string";
    if (tok.startsWith("$")) return "type";
    if (tok.trimStart().startsWith("-")) return "attr";
    return "keyword";
  });
}

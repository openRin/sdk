export interface MathSlot {
  id: string;
  expr: string;
  displayMode: boolean;
}

export function escapeMathHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function isEscaped(line: string, index: number): boolean {
  let backslashes = 0;
  for (let j = index - 1; j >= 0 && line[j] === "\\"; j -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function findClosingSingleDollar(line: string, start: number): number {
  for (let j = start; j < line.length; j += 1) {
    if (line[j] !== "$") continue;
    if (isEscaped(line, j)) continue;
    if (line[j + 1] === "$") {
      j += 1;
      continue;
    }
    return j;
  }
  return -1;
}

function isValidInlineMath(raw: string, nextChar: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;

  const startsWithSpace = /^\s/.test(raw);
  const endsWithSpace = /\s$/.test(raw);

  if (startsWithSpace !== endsWithSpace) {
    return false;
  }

  if (!startsWithSpace) {
    // Tight form: reject currency pairs such as `$10/$20`.
    return !(/^\d/.test(trimmed) && /[0-9]/.test(nextChar));
  }

  // Symmetric space-padded form: require letters, digits, or a LaTeX backslash.
  if (!/[\p{L}\p{N}\\]/u.test(trimmed)) {
    return false;
  }
  // Reject currency prose like `$ 5 and $ 10` or `$ 50 USD $`.
  if (/^\d[\d,.]*\s+[a-zA-Z]{2,}/.test(trimmed) && !/[\\^_=+\-*/<>|{}()]/.test(trimmed)) {
    return false;
  }
  if (/^\d/.test(trimmed) && /[0-9]/.test(nextChar)) {
    return false;
  }
  return true;
}

function replaceInlineMath(text: string, mathSlots: MathSlot[]): string {
  return text
    .split("\n")
    .map((line) => {
      if (!line.includes("$")) return line;
      let out = "";
      let i = 0;
      while (i < line.length) {
        if (line[i] !== "$" || isEscaped(line, i) || line[i + 1] === "$") {
          if (line[i] === "$" && line[i + 1] === "$") {
            out += "$$";
            i += 2;
            continue;
          }
          out += line[i] ?? "";
          i += 1;
          continue;
        }
        const close = findClosingSingleDollar(line, i + 1);
        if (close === -1) {
          out += line.slice(i);
          break;
        }
        const raw = line.slice(i + 1, close);
        const nextChar = line[close + 1] ?? "";
        if (isValidInlineMath(raw, nextChar)) {
          const id = `RIN_MATH_SLOT_${mathSlots.length}`;
          mathSlots.push({ id, expr: raw.trim(), displayMode: false });
          out += `<span data-rin-math="${id}"></span>`;
          i = close + 1;
        } else {
          out += line[i] ?? "";
          i += 1;
        }
      }
      return out;
    })
    .join("\n");
}

const OPEN_FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HTML_CODE_OPEN_RE = /^<(code|pre)(?=[\s>])/i;

function isClosingFenceLine(line: string, fenceChar: string, fenceLen: number): boolean {
  const match = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
  if (!match) return false;
  const marker = match[1]!;
  return marker[0] === fenceChar && marker.length >= fenceLen;
}

function findParagraphEnd(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const nl = text.indexOf("\n", i);
    if (nl === -1) return text.length;
    let j = nl + 1;
    while (j < text.length && (text[j] === " " || text[j] === "\t")) j += 1;
    if (j < text.length && text[j] === "\n") return nl;
    if (text.startsWith("@@RIN_PROTECTED_CODE_", nl + 1)) return nl;
    i = nl + 1;
  }
  return text.length;
}

function findMatchingBackticks(
  text: string,
  start: number,
  tickLen: number,
  limit: number,
): number {
  let i = start;
  while (i < limit) {
    if (text[i] !== "`") {
      i += 1;
      continue;
    }
    let end = i;
    while (end < limit && text[end] === "`") end += 1;
    if (end - i === tickLen) return end;
    i = end;
  }
  return -1;
}

function findClosingHtmlCodeTag(text: string, from: number, tag: string): number {
  const re = new RegExp(`</${tag}[ \t\r\n]*>`, "gi");
  re.lastIndex = from;
  const match = re.exec(text);
  return match ? match.index + match[0].length : -1;
}

function protectCodeRegions(markdown: string, protectedCode: string[]): string {
  const stash = (raw: string): string => {
    const idx = protectedCode.length;
    protectedCode.push(raw);
    return `@@RIN_PROTECTED_CODE_${idx}@@`;
  };

  // Pass 1: Protect CommonMark fenced code blocks (line-start ``` or ~~~)
  const lines = markdown.split("\n");
  const afterFences: string[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let fenceLines: string[] = [];

  for (const line of lines) {
    if (inFence) {
      fenceLines.push(line);
      if (isClosingFenceLine(line, fenceChar, fenceLen)) {
        afterFences.push(stash(fenceLines.join("\n")));
        inFence = false;
        fenceLines = [];
      }
      continue;
    }
    const openMatch = OPEN_FENCE_RE.exec(line);
    if (openMatch) {
      const marker = openMatch[1]!;
      const info = openMatch[2] ?? "";
      // Per CommonMark, backtick fence info strings cannot contain backticks.
      if (marker[0] !== "`" || !info.includes("`")) {
        inFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
        fenceLines = [line];
        continue;
      }
    }
    afterFences.push(line);
  }
  if (inFence && fenceLines.length > 0) {
    afterFences.push(stash(fenceLines.join("\n")));
  }

  // Pass 2: Protect raw HTML <code>/<pre> elements and exact-length inline backtick spans
  const text = afterFences.join("\n");
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\" && i + 1 < text.length && text[i + 1] === "`") {
      out += "\\`";
      i += 2;
      continue;
    }
    if (ch === "<") {
      const tagMatch = HTML_CODE_OPEN_RE.exec(text.slice(i, i + 10));
      if (tagMatch) {
        const tagName = tagMatch[1]!.toLowerCase();
        const closeEnd = findClosingHtmlCodeTag(text, i + tagMatch[0].length, tagName);
        if (closeEnd !== -1) {
          out += stash(text.slice(i, closeEnd));
          i = closeEnd;
          continue;
        }
      }
    }
    if (ch === "`") {
      let runEnd = i;
      while (runEnd < text.length && text[runEnd] === "`") runEnd += 1;
      const tickLen = runEnd - i;
      const paraEnd = findParagraphEnd(text, runEnd);
      const closeEnd = findMatchingBackticks(text, runEnd, tickLen, paraEnd);
      if (closeEnd !== -1) {
        out += stash(text.slice(i, closeEnd));
        i = closeEnd;
      } else {
        out += text.slice(i, runEnd);
        i = runEnd;
      }
      continue;
    }
    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Protects `$...$` and `$$...$$` LaTeX expressions from Markdown parsing while
 * leaving CommonMark fenced blocks, raw HTML `<code>`/`<pre>`, and inline code spans untouched.
 */
export function preprocessMathPlaceholders(markdown: string): {
  source: string;
  mathSlots: MathSlot[];
} {
  const protectedCode: string[] = [];
  let working = protectCodeRegions(markdown, protectedCode);

  const mathSlots: MathSlot[] = [];

  working = working.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr: string) => {
    const id = `RIN_MATH_SLOT_${mathSlots.length}`;
    mathSlots.push({ id, expr: expr.trim(), displayMode: true });
    return `\n<div data-rin-math="${id}"></div>\n`;
  });

  working = replaceInlineMath(working, mathSlots);

  working = working.replace(/@@RIN_PROTECTED_CODE_(\d+)@@/g, (_, idxStr: string) => {
    const idx = Number.parseInt(idxStr, 10);
    return protectedCode[idx] ?? "";
  });

  return { source: working, mathSlots };
}

/**
 * Restores math placeholders into sanitized-safe raw LaTeX containers for
 * client-side KaTeX hydration on the reader.
 */
export function restoreMathPlaceholdersAsRaw(html: string, mathSlots: readonly MathSlot[]): string {
  if (mathSlots.length === 0) {
    return html;
  }
  let out = html;
  for (const slot of mathSlots) {
    const marker = slot.displayMode
      ? `<div data-rin-math="${slot.id}"></div>`
      : `<span data-rin-math="${slot.id}"></span>`;
    const replacement = slot.displayMode
      ? `<div class="rin-math-block" data-rin-math="block">${escapeMathHtml(slot.expr)}</div>`
      : `<span class="rin-math-inline" data-rin-math="inline">${escapeMathHtml(slot.expr)}</span>`;
    out = out.replace(marker, () => replacement);
  }
  return out;
}

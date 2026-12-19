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

/**
 * Protects `$...$` and `$$...$$` LaTeX expressions from Markdown parsing while
 * leaving fenced and inline code untouched.
 */
export function preprocessMathPlaceholders(markdown: string): {
  source: string;
  mathSlots: MathSlot[];
} {
  const protectedCode: string[] = [];
  let working = markdown.replace(/```[\s\S]*?```|`[^`\n]+`/g, (match) => {
    const idx = protectedCode.length;
    protectedCode.push(match);
    return `@@RIN_PROTECTED_CODE_${idx}@@`;
  });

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

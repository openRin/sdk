export interface FootnoteItem {
  number: number;
  label: string;
  content: string;
  refCount: number;
}
export interface ExtractedFootnotes {
  source: string;
  footnotes: FootnoteItem[];
}

const DEF_RE = /^ {0,3}\[\^([\p{L}\p{N}_-]+)\]:(?:[ \t]+(.*)|[ \t]*)$/u;
const REF_RE = /\[\^([\p{L}\p{N}_-]+)\]/gu;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const CONT_RE = /^(?: {2,}|\t)/;
const INDENT_CODE_RE = /^(?: {4}|\t)/;
const SUP_DIGITS = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const toSup = (n: number): string => String(n).replace(/\d/g, (d) => SUP_DIGITS[Number(d)] ?? d);
const refIdOf = (num: number, count: number): string =>
  count === 1 ? `fnref-${num}` : `fnref-${num}-${count}`;

function createCodeTracker() {
  let fenceChar = "";
  let fenceLen = 0;
  let inIndent = false;
  let prevBlank = true;
  const skip = (b = false) => {
    prevBlank = b;
    return true;
  };
  return {
    consume(line: string): boolean {
      if (fenceChar) {
        const t = line.replace(/^ {0,3}/, "").trimEnd();
        if (t.length >= fenceLen && [...t].every((c) => c === fenceChar)) fenceChar = "";
        return skip();
      }
      const blank = !line.trim();
      if (inIndent && (blank || INDENT_CODE_RE.test(line))) return skip(blank);
      inIndent = false;
      const fence = FENCE_RE.exec(line);
      if (fence) {
        [fenceChar, fenceLen] = [fence[1]![0]!, fence[1]!.length];
        return skip();
      }
      if (prevBlank && INDENT_CODE_RE.test(line)) {
        inIndent = true;
        return skip();
      }
      prevBlank = blank;
      return false;
    },
    resetBlank: () => {
      prevBlank = true;
    },
  };
}

function replaceRefsInLine(line: string, onRef: (label: string) => string | null): string {
  if (!line.includes("[^")) return line;
  const sub = (s: string) =>
    s.replace(REF_RE, (full, label: string, off: number, src: string) =>
      src[off + full.length] === "(" ? full : (onRef(label) ?? full),
    );
  let out = "";
  let buf = "";
  for (let i = 0; i < line.length; ) {
    const ch = line[i]!;
    if (ch === "\\" && i + 1 < line.length) {
      out += sub(buf) + line.slice(i, i + 2);
      buf = "";
      i += 2;
      continue;
    }
    if (ch !== "`") {
      buf += ch;
      i += 1;
      continue;
    }
    let end = i;
    while (line[end] === "`") end += 1;
    const len = end - i;
    const m = new RegExp(`(?<!\`)\`{${len}}(?!\`)`).exec(line.slice(end));
    if (m) {
      out += sub(buf) + line.slice(i, end + m.index + len);
      buf = "";
      i = end + m.index + len;
    } else {
      buf += line.slice(i, end);
      i = end;
    }
  }
  return out + sub(buf);
}

function collectDef(lines: string[], start: number, first: string) {
  const content: string[] = first ? [first] : [];
  let cur = start + 1;
  while (cur < lines.length) {
    const next = lines[cur]!;
    if (CONT_RE.test(next)) content.push(next.replace(/^(?:\t| {2,4})/, ""));
    else if (!next.trim()) {
      let look = cur + 1;
      while (look < lines.length && !lines[look]!.trim()) look += 1;
      if (look >= lines.length || !CONT_RE.test(lines[look]!)) break;
      content.push(...Array<string>(look - cur).fill(""));
      cur = look - 1;
    } else break;
    cur += 1;
  }
  return { text: content.join("\n").trim(), end: cur };
}

/**
 * Extracts GFM-style footnote definitions (`[^label]: ...`) outside code blocks
 * and replaces matching inline references (`[^label]`) with superscript links.
 */
export function extractFootnotes(markdown: string): ExtractedFootnotes {
  if (!markdown.includes("[^")) return { source: markdown, footnotes: [] };
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const defs = new Map<string, string>();
  const bodyLines: string[] = [];
  const defCode = createCodeTracker();
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const m = defCode.consume(line) ? null : DEF_RE.exec(line);
    if (!m) {
      bodyLines.push(line);
      continue;
    }
    const { text, end } = collectDef(lines, i, m[2] ?? "");
    if (!defs.has(m[1]!)) defs.set(m[1]!, text);
    i = end - 1;
    if (bodyLines.at(-1)?.trim() && end < lines.length && lines[end]!.trim()) bodyLines.push("");
    defCode.resetBlank();
  }
  if (defs.size === 0) return { source: markdown, footnotes: [] };

  const byLabel = new Map<string, FootnoteItem>();
  const footnotes: FootnoteItem[] = [];
  const refCode = createCodeTracker();
  const source = bodyLines
    .map((line) => {
      if (refCode.consume(line)) return line;
      return replaceRefsInLine(line, (label) => {
        if (!defs.has(label)) return null;
        let item = byLabel.get(label);
        if (!item) {
          item = { number: footnotes.length + 1, label, content: defs.get(label)!, refCount: 0 };
          byLabel.set(label, item);
          footnotes.push(item);
        }
        item.refCount += 1;
        return `<sup class="rin-footnote-ref"><a href="#fn-${item.number}" id="${refIdOf(item.number, item.refCount)}" data-footnote-ref="">${item.number}</a></sup>`;
      });
    })
    .join("\n");
  return { source, footnotes };
}

/** Renders referenced footnotes into `<section class="rin-footnotes">` without an `<h2>` heading. */
export function renderFootnotesSection(
  footnotes: readonly FootnoteItem[],
  renderMarkdown: (markdown: string) => string,
): string {
  if (footnotes.length === 0) return "";
  const items = footnotes
    .map((item) => {
      const rendered = item.content ? renderMarkdown(item.content).trim() : "";
      const backlinks = Array.from({ length: item.refCount }, (_, i) => {
        const sym = i === 0 ? "↩" : `↩${toSup(i + 1)}`;
        return `<a href="#${refIdOf(item.number, i + 1)}" class="rin-footnote-backref" data-footnote-backref="" aria-label="Back to content">${sym}</a>`;
      }).join(" ");
      const body = rendered
        ? rendered.endsWith("</p>")
          ? `${rendered.slice(0, -4)} ${backlinks}</p>`
          : `${rendered} ${backlinks}`
        : backlinks;
      return `<li id="fn-${item.number}">${body}</li>`;
    })
    .join("");
  return `\n<section class="rin-footnotes" data-footnotes=""><hr /><ol>${items}</ol></section>\n`;
}

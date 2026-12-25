export const SEARCH_MATCH_ATTR = "data-rin-search-match";

export interface SectionDomSearchEntry {
  readonly text: string;
  readonly hasContent: boolean;
}

export type SectionDomSearchMap = Readonly<Record<string, SectionDomSearchEntry>>;

const ATTRIBUTE_QUERY_SELECTOR = "input, textarea, select, button, label, [aria-label], [title]";
const SEARCHABLE_ATTRIBUTES = ["placeholder", "aria-label", "title"] as const;

const DIRECT_FIELD_CANDIDATE_SELECTOR = [
  ".rin-field",
  ".rin-checkbox",
  ".rin-switch",
  ".rin-toggle",
  ".rin-upload-wrap",
  ".admin-setting-row",
  ".admin-field-row",
  ".r2-cache-rule-card",
  "[data-rin-search-unit]",
  ".schema-group",
  '.rin-column[data-gap="1"]',
].join(", ");

function normalizeSearchText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().toLowerCase();
}

function collectElementAttributeText(el: Element, parts: string[]): void {
  for (const attr of SEARCHABLE_ATTRIBUTES) {
    const value = el.getAttribute(attr);
    if (value) parts.push(value);
  }
}

export function parseSearchTerms(rawQuery: string): string[] {
  const normalized = rawQuery.trim().toLowerCase();
  return normalized ? normalized.split(/\s+/).filter(Boolean) : [];
}

export function matchesSearchTerms(haystack: string, terms: readonly string[]): boolean {
  if (terms.length === 0) return true;
  const normalized = haystack.toLowerCase();
  return terms.every((term) => normalized.includes(term.toLowerCase()));
}

export function extractElementSearchText(el: Element | null | undefined): string {
  if (!el) return "";
  const parts: string[] = [];
  if (el.textContent) parts.push(el.textContent);
  collectElementAttributeText(el, parts);
  for (const node of el.querySelectorAll(ATTRIBUTE_QUERY_SELECTOR)) {
    collectElementAttributeText(node, parts);
  }
  return normalizeSearchText(parts.join(" "));
}

export function extractSectionSearchText(root: Element | null | undefined): SectionDomSearchEntry {
  if (!root) return { text: "", hasContent: false };
  const hasContent = root.children.length > 0 && (root.textContent?.trim().length ?? 0) > 0;
  return hasContent
    ? { text: extractElementSearchText(root), hasContent: true }
    : { text: "", hasContent: false };
}

function collectHighlightCandidates(root: Element): Element[] {
  const seen = new Set<Element>();
  const candidates: Element[] = [];

  for (const el of root.querySelectorAll(DIRECT_FIELD_CANDIDATE_SELECTOR)) {
    if (!seen.has(el)) {
      seen.add(el);
      candidates.push(el);
    }
  }

  for (const col of root.querySelectorAll(".rin-column")) {
    if (seen.has(col)) continue;
    const hasDirectFieldLabel = Array.from(col.children).some((child) =>
      child.classList.contains("rin-field-label"),
    );
    if (hasDirectFieldLabel) {
      seen.add(col);
      candidates.push(col);
    }
  }

  return candidates;
}

export function clearSearchHighlights(root: Element | null | undefined): void {
  if (!root) return;
  if (root.hasAttribute(SEARCH_MATCH_ATTR)) {
    root.removeAttribute(SEARCH_MATCH_ATTR);
  }
  for (const el of root.querySelectorAll(`[${SEARCH_MATCH_ATTR}]`)) {
    el.removeAttribute(SEARCH_MATCH_ATTR);
  }
}

export function applySearchHighlights(
  root: Element | null | undefined,
  terms: readonly string[],
): void {
  clearSearchHighlights(root);
  if (!root || terms.length === 0) return;

  const matching: Element[] = [];
  for (const candidate of collectHighlightCandidates(root)) {
    if (matchesSearchTerms(extractElementSearchText(candidate), terms)) {
      matching.push(candidate);
    }
  }

  for (const candidate of matching) {
    const hasNestedMatch = matching.some(
      (other) => other !== candidate && candidate.contains(other),
    );
    if (!hasNestedMatch) {
      candidate.setAttribute(SEARCH_MATCH_ATTR, "true");
    }
  }
}

export function indexSectionElements(
  sectionRefs: ReadonlyMap<string, Element>,
  prev?: SectionDomSearchMap,
): { map: Record<string, SectionDomSearchEntry>; changed: boolean } {
  const next: Record<string, SectionDomSearchEntry> = {};
  let changed = !prev || Object.keys(prev).length !== sectionRefs.size;

  for (const [id, el] of sectionRefs.entries()) {
    const entry = extractSectionSearchText(el);
    next[id] = entry;
    const old = prev?.[id];
    if (!old || old.text !== entry.text || old.hasContent !== entry.hasContent) {
      changed = true;
    }
  }

  return { map: next, changed };
}

export function syncSectionHighlights(
  sectionRefs: ReadonlyMap<string, Element>,
  rawQuery: string,
  matchedIds: ReadonlySet<string>,
): void {
  const terms = parseSearchTerms(rawQuery);
  for (const [id, el] of sectionRefs.entries()) {
    if (terms.length > 0 && matchedIds.has(id)) {
      applySearchHighlights(el, terms);
    } else {
      clearSearchHighlights(el);
    }
  }
}

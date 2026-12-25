import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RegisteredAdminSlotItem } from "@openrin/admin-runtime";
import {
  groupSettingsSections,
  type ResolvedSettingsSection,
  resolveLastVisibleSectionId,
} from "../admin/settings-nav.ts";
import {
  applySearchHighlights,
  clearSearchHighlights,
  extractSectionSearchText,
  indexSectionElements,
  matchesSearchTerms,
  parseSearchTerms,
  SEARCH_MATCH_ATTR,
  syncSectionHighlights,
} from "../admin/settings-search.ts";

interface FakeNodeOptions {
  readonly tag?: string;
  readonly classes?: readonly string[];
  readonly attrs?: Readonly<Record<string, string>>;
  readonly text?: string;
  readonly children?: readonly FakeElement[];
}

class FakeClassList {
  private readonly items: Set<string>;
  constructor(classes: readonly string[] = []) {
    this.items = new Set(classes);
  }
  contains(cls: string): boolean {
    return this.items.has(cls);
  }
}

class FakeElement {
  readonly tagName: string;
  readonly classList: FakeClassList;
  readonly children: FakeElement[] = [];
  private readonly attrs = new Map<string, string>();
  private readonly ownText: string;

  constructor(opts: FakeNodeOptions = {}) {
    this.tagName = (opts.tag ?? "div").toUpperCase();
    this.classList = new FakeClassList(opts.classes);
    this.ownText = opts.text ?? "";
    if (opts.attrs) {
      for (const [k, v] of Object.entries(opts.attrs)) {
        this.attrs.set(k, v);
      }
    }
    if (opts.children) {
      this.children.push(...opts.children);
    }
  }

  get textContent(): string {
    const childText = this.children.map((c) => c.textContent).join(" ");
    return [this.ownText, childText].filter(Boolean).join(" ");
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((child) => child.contains(target));
  }

  private matchesSimpleSelector(selector: string): boolean {
    const trimmed = selector.trim();
    if (!trimmed) return false;
    const attrRegex = /\[([^\]=]+)(?:="([^"]*)")?\]/g;
    const attrChecks: Array<{ name: string; value?: string }> = [];
    const withoutAttrs = trimmed.replace(attrRegex, (_m, name: string, val?: string) => {
      attrChecks.push({ name, value: val });
      return "";
    });

    for (const check of attrChecks) {
      if (!this.attrs.has(check.name)) return false;
      if (check.value !== undefined && this.attrs.get(check.name) !== check.value) return false;
    }

    if (!withoutAttrs) return true;
    const classParts = withoutAttrs.split(".");
    const tagPart = classParts[0] ?? "";
    if (tagPart && this.tagName !== tagPart.toUpperCase()) return false;
    for (const cls of classParts.slice(1)) {
      if (cls && !this.classList.contains(cls)) return false;
    }
    return true;
  }

  querySelectorAll(selectorList: string): FakeElement[] {
    const selectors = selectorList
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const out: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (selectors.some((sel) => child.matchesSimpleSelector(sel))) {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }
}

function el(opts: FakeNodeOptions = {}): FakeElement {
  return new FakeElement(opts);
}

function asDomElement(fake: FakeElement): Element {
  return fake as unknown as Element;
}

function makeSection(
  id: string,
  title: string,
  group: ResolvedSettingsSection["group"],
  searchText = title.toLowerCase(),
): ResolvedSettingsSection {
  return {
    id,
    title,
    group,
    searchText,
    slot: { id, component: {} } as RegisteredAdminSlotItem,
  };
}

describe("settings-search", () => {
  test("parseSearchTerms splits whitespace and normalizes case", () => {
    expect(parseSearchTerms("")).toEqual([]);
    expect(parseSearchTerms("   \t\n  ")).toEqual([]);
    expect(parseSearchTerms("  R2   域名  ")).toEqual(["r2", "域名"]);
    expect(parseSearchTerms("Turnstile Secret")).toEqual(["turnstile", "secret"]);
  });

  test("matchesSearchTerms requires every term", () => {
    expect(matchesSearchTerms("Cloudflare R2 自定义访问域名", ["r2", "域名"])).toBe(true);
    expect(matchesSearchTerms("Cloudflare R2 存储桶", ["r2", "域名"])).toBe(false);
    expect(matchesSearchTerms("Anything", [])).toBe(true);
  });

  test("extractSectionSearchText collects text, placeholders, aria-labels, and titles", () => {
    const sectionRoot = el({
      classes: ["settings-section-content"],
      children: [
        el({
          classes: ["rin-card"],
          children: [
            el({ tag: "h2", text: "媒体存储" }),
            el({
              classes: ["rin-field"],
              children: [
                el({ tag: "label", classes: ["rin-field-label"], text: "自定义访问域名" }),
                el({
                  tag: "input",
                  attrs: { placeholder: "https://media.example.com", title: "R2 Public Host" },
                }),
              ],
            }),
            el({
              tag: "button",
              classes: ["rin-checkbox"],
              attrs: { "aria-label": "启用路径风格访问" },
              text: "Force Path Style",
            }),
          ],
        }),
      ],
    });

    const entry = extractSectionSearchText(asDomElement(sectionRoot));
    expect(entry.hasContent).toBe(true);
    expect(matchesSearchTerms(entry.text, ["r2", "域名"])).toBe(true);
    expect(matchesSearchTerms(entry.text, ["media.example.com"])).toBe(true);
    expect(matchesSearchTerms(entry.text, ["路径风格"])).toBe(true);
    expect(matchesSearchTerms(entry.text, ["force", "path"])).toBe(true);
  });

  test("extractSectionSearchText marks empty or whitespace-only sections as hasContent: false", () => {
    expect(extractSectionSearchText(null)).toEqual({ text: "", hasContent: false });
    expect(extractSectionSearchText(asDomElement(el()))).toEqual({ text: "", hasContent: false });
    const whitespaceOnly = el({ children: [el({ text: "   \n  " })] });
    expect(extractSectionSearchText(asDomElement(whitespaceOnly))).toEqual({
      text: "",
      hasContent: false,
    });
  });

  test("groupSettingsSections matches rendered DOM fields even when sidebar title does not match", () => {
    const storageSection = makeSection("media-storage", "媒体存储", "content", "媒体存储");
    const turnstileSection = makeSection("turnstile-settings", "评论防护", "security", "评论防护");
    const emptyR2Cache = makeSection("r2-cache", "R2 缓存", "performance", "r2 缓存 cache control");

    const storageDom = el({
      children: [
        el({
          classes: ["rin-card"],
          children: [
            el({
              classes: ["rin-field"],
              children: [
                el({ tag: "label", text: "R2 公开访问域名" }),
                el({ tag: "input", attrs: { placeholder: "https://cdn.example.com" } }),
              ],
            }),
          ],
        }),
      ],
    });

    const turnstileDom = el({
      children: [
        el({
          classes: ["rin-card"],
          children: [
            el({
              tag: "button",
              classes: ["rin-checkbox"],
              text: "Enable Cloudflare Turnstile",
            }),
            el({
              classes: ["rin-field"],
              children: [
                el({ tag: "label", text: "Turnstile Secret Key" }),
                el({ tag: "input", attrs: { placeholder: "0x4AAAAAAA..." } }),
              ],
            }),
          ],
        }),
      ],
    });

    const emptyDom = el();

    const domMap = {
      "media-storage": extractSectionSearchText(asDomElement(storageDom)),
      "turnstile-settings": extractSectionSearchText(asDomElement(turnstileDom)),
      "r2-cache": extractSectionSearchText(asDomElement(emptyDom)),
    };

    const sections = [storageSection, turnstileSection, emptyR2Cache];

    // Multi-word CJK + ASCII match inside rendered DOM
    const byR2Domain = groupSettingsSections(sections, "r2 域名", domMap);
    expect(byR2Domain.matched.map((s) => s.id)).toEqual(["media-storage"]);

    // Placeholder match
    const byPlaceholder = groupSettingsSections(sections, "cdn.example.com", domMap);
    expect(byPlaceholder.matched.map((s) => s.id)).toEqual(["media-storage"]);

    // Multi-word English match inside Turnstile field label
    const byTurnstileSecret = groupSettingsSections(sections, "turnstile secret", domMap);
    expect(byTurnstileSecret.matched.map((s) => s.id)).toEqual(["turnstile-settings"]);

    // Empty conditional section is excluded during search even though its static searchText matches
    const byCache = groupSettingsSections(sections, "cache", domMap);
    expect(byCache.matched).toEqual([]);

    // Empty query preserves all sections
    const noQuery = groupSettingsSections(sections, "   ", domMap);
    expect(noQuery.matched.map((s) => s.id)).toEqual([
      "media-storage",
      "turnstile-settings",
      "r2-cache",
    ]);
  });

  test("applySearchHighlights marks tightest matching field container and clears cleanly", () => {
    const timezoneField = el({
      classes: ["rin-field"],
      children: [
        el({ tag: "label", classes: ["rin-field-label"], text: "站点时区" }),
        el({ tag: "button", text: "Asia/Shanghai" }),
      ],
    });
    const timezoneWithHint = el({
      classes: ["rin-column"],
      attrs: { "data-gap": "1" },
      children: [
        timezoneField,
        el({ tag: "span", classes: ["rin-text"], text: "影响文章发布时间与归档分组" }),
      ],
    });
    const localesField = el({
      classes: ["rin-column"],
      attrs: { "data-gap": "2" },
      children: [
        el({ tag: "span", classes: ["rin-field-label"], text: "启用语言" }),
        el({ tag: "button", text: "日本語" }),
      ],
    });
    const checkbox = el({
      tag: "button",
      classes: ["rin-checkbox"],
      text: "评论需要审核",
    });

    const root = el({
      classes: ["settings-section-content"],
      children: [
        el({
          classes: ["rin-card"],
          children: [timezoneWithHint, localesField, checkbox],
        }),
      ],
    });

    // 1. Matching inner field highlights ONLY the tightest .rin-field, NOT the outer .rin-column
    applySearchHighlights(asDomElement(root), parseSearchTerms("时区"));
    expect(timezoneField.getAttribute(SEARCH_MATCH_ATTR)).toBe("true");
    expect(timezoneWithHint.hasAttribute(SEARCH_MATCH_ATTR)).toBe(false);
    expect(localesField.hasAttribute(SEARCH_MATCH_ATTR)).toBe(false);
    expect(checkbox.hasAttribute(SEARCH_MATCH_ATTR)).toBe(false);

    // 2. Matching field label + sibling hint highlights the wrapping .rin-column[data-gap="1"]
    applySearchHighlights(asDomElement(root), parseSearchTerms("时区 归档"));
    expect(timezoneField.hasAttribute(SEARCH_MATCH_ATTR)).toBe(false);
    expect(timezoneWithHint.getAttribute(SEARCH_MATCH_ATTR)).toBe("true");

    // 3. Matching .rin-column with direct .rin-field-label highlights that field group
    applySearchHighlights(asDomElement(root), parseSearchTerms("日本語"));
    expect(localesField.getAttribute(SEARCH_MATCH_ATTR)).toBe("true");
    expect(timezoneWithHint.hasAttribute(SEARCH_MATCH_ATTR)).toBe(false);

    // 4. Matching checkbox highlights .rin-checkbox
    applySearchHighlights(asDomElement(root), parseSearchTerms("审核"));
    expect(checkbox.getAttribute(SEARCH_MATCH_ATTR)).toBe("true");
    expect(localesField.hasAttribute(SEARCH_MATCH_ATTR)).toBe(false);

    // 5. clearSearchHighlights removes all match attributes cleanly
    clearSearchHighlights(asDomElement(root));
    expect(root.querySelectorAll(`[${SEARCH_MATCH_ATTR}]`)).toEqual([]);
  });

  test("indexSectionElements, syncSectionHighlights, and resolveLastVisibleSectionId stay in sync", () => {
    const fieldA = el({
      classes: ["rin-field"],
      children: [el({ tag: "label", text: "CORS Origins" })],
    });
    const sectionA = el({ children: [el({ classes: ["rin-card"], children: [fieldA] })] });
    const sectionB = el();

    const refs = new Map<string, Element>([
      ["advanced-settings", asDomElement(sectionA)],
      ["empty-section", asDomElement(sectionB)],
    ]);

    const first = indexSectionElements(refs);
    expect(first.changed).toBe(true);
    expect(first.map["advanced-settings"]?.hasContent).toBe(true);
    expect(first.map["empty-section"]?.hasContent).toBe(false);

    const second = indexSectionElements(refs, first.map);
    expect(second.changed).toBe(false);

    syncSectionHighlights(refs, "cors", new Set(["advanced-settings"]));
    expect(fieldA.getAttribute(SEARCH_MATCH_ATTR)).toBe("true");

    syncSectionHighlights(refs, "", new Set(["advanced-settings"]));
    expect(fieldA.hasAttribute(SEARCH_MATCH_ATTR)).toBe(false);

    const resolved = [
      makeSection("a", "A", "general"),
      makeSection("b", "B", "content"),
      makeSection("c", "C", "security"),
    ];
    expect(resolveLastVisibleSectionId(resolved, true, "a", new Set(["a", "b"]))).toBe("b");
    expect(resolveLastVisibleSectionId(resolved, false, "a", new Set(["a", "b"]))).toBe("a");
    expect(resolveLastVisibleSectionId(resolved, true, "a", new Set())).toBe("");
  });

  test("removes stale .nav-row selector, supports [data-rin-search-unit], and avoids opacity dimming on locale tags", () => {
    const searchSrc = readFileSync(resolve(import.meta.dir, "../admin/settings-search.ts"), "utf8");
    const lessSrc = readFileSync(resolve(import.meta.dir, "../admin/settings-page.less"), "utf8");
    const generalSrc = readFileSync(
      resolve(import.meta.dir, "../admin/GeneralSettingsSection.vue"),
      "utf8",
    );

    expect(searchSrc).not.toContain('".nav-row"');
    expect(searchSrc).toContain('"[data-rin-search-unit]"');
    expect(searchSrc).not.toContain('".r2-cache-rule-card"');
    expect(lessSrc).not.toContain(".nav-row");
    expect(lessSrc).not.toContain(".r2-cache-rule-card");
    expect(lessSrc).toContain(":not([data-rin-search-unit])");
    expect(generalSrc).not.toContain("opacity: 0.6");
    expect(generalSrc).toContain(":aria-pressed=");

    const unit = el({
      attrs: { "data-rin-search-unit": "" },
      children: [el({ tag: "span", text: "Custom Rule Pattern" })],
    });
    const root = el({ classes: ["settings-section-content"], children: [unit] });
    applySearchHighlights(asDomElement(root), parseSearchTerms("rule pattern"));
    expect(unit.getAttribute(SEARCH_MATCH_ATTR)).toBe("true");
  });
});

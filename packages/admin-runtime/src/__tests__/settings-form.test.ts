import { describe, expect, test } from "bun:test";
import type { AdminSettingsResponse } from "@openrin/contracts";
import { computed, reactive } from "vue";
import {
  applySettingsToForm,
  buildSettingsUpdatePayload,
  createDefaultSettingsForm,
  ensureSettingsSection,
  hasSettingsFormChanges,
  recordSettingsBaseline,
  snapshotSettingsForm,
} from "../lib/settings-form.ts";

function makeResponse(overrides: Partial<AdminSettingsResponse> = {}): AdminSettingsResponse {
  return {
    siteName: "Rin",
    siteDescription: "Edge blog",
    siteAvatar: "",
    siteFavicon: "",
    siteFooter: "",
    siteHead: "",
    pageSize: 10,
    i18n: {
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN", "en"],
      showUntranslatedInList: true,
    },
    activeThemeId: "classic",
    themeSettings: {},
    themes: [],
    modules: {},
    corsOrigins: [],
    navigation: null,
    builtinNavItems: [
      { target: "/", path: "/", labels: { en: "Home", "zh-CN": "首页" }, defaultLabel: "Home" },
    ],
    sections: {},
    ...overrides,
  };
}

describe("settings-form navigation handling", () => {
  test("includes navigation in apply, snapshot, and payload while excluding builtinNavItems", () => {
    const form = createDefaultSettingsForm();
    applySettingsToForm(
      form,
      makeResponse({
        navigation: [
          {
            id: "custom:1",
            kind: "custom",
            href: "/about",
            label: "About",
            labels: { "zh-CN": "关于" },
            visible: true,
          },
        ],
      }),
    );

    const before = snapshotSettingsForm(form);
    form.builtinNavItems = [
      ...form.builtinNavItems,
      { target: "/tags", path: "/tags", labels: { en: "Tags" }, defaultLabel: "Tags" },
    ];
    expect(snapshotSettingsForm(form)).toBe(before);

    const payload = buildSettingsUpdatePayload(form);
    expect("builtinNavItems" in payload).toBe(false);
    expect(payload.navigation).toEqual([
      {
        id: "custom:1",
        kind: "custom",
        href: "/about",
        label: "About",
        labels: { "zh-CN": "关于" },
        visible: true,
      },
    ]);

    form.navigation = null;
    expect(snapshotSettingsForm(form)).not.toBe(before);
    expect(buildSettingsUpdatePayload(form).navigation).toBeNull();
  });

  test("round-trips site timezone through apply, snapshot, and update payload", () => {
    const form = createDefaultSettingsForm();
    expect(form.timezone).toBe("");

    applySettingsToForm(
      form,
      makeResponse({
        i18n: {
          defaultLocale: "zh-CN",
          enabledLocales: ["zh-CN", "en"],
          showUntranslatedInList: true,
          timezone: "Asia/Tokyo",
        },
      }),
    );
    expect(form.timezone).toBe("Asia/Tokyo");
    const before = snapshotSettingsForm(form);
    expect(buildSettingsUpdatePayload(form).i18n?.timezone).toBe("Asia/Tokyo");

    form.timezone = "";
    expect(snapshotSettingsForm(form)).not.toBe(before);
    expect(buildSettingsUpdatePayload(form).i18n?.timezone).toBe("");
  });

  test("round-trips siteHead through apply, snapshot, and update payload", () => {
    const form = createDefaultSettingsForm();
    expect(form.siteHead).toBe("");

    const snippet = '<meta name="verify" content="123" />';
    applySettingsToForm(form, makeResponse({ siteHead: snippet }));
    expect(form.siteHead).toBe(snippet);
    const before = snapshotSettingsForm(form);
    expect(buildSettingsUpdatePayload(form).siteHead).toBe(snippet);

    form.siteHead = `${snippet}\n<style>body{}</style>`;
    expect(snapshotSettingsForm(form)).not.toBe(before);
    expect(buildSettingsUpdatePayload(form).siteHead).toBe(`${snippet}\n<style>body{}</style>`);
  });

  test("round-trips siteFaviconVariants and siteAvatarVariants through apply, snapshot, and update payload", () => {
    const form = createDefaultSettingsForm();
    expect(form.siteFaviconVariants).toEqual({});
    expect(form.siteAvatarVariants).toEqual({});

    const favVariants = {
      sm: "/blob/fav-32.webp",
      md: "/blob/fav-64.webp",
      apple: "/blob/fav-180.webp",
    };
    const avatarVariants = {
      sm: "/blob/avatar-64.webp",
      md: "/blob/avatar-128.webp",
    };
    applySettingsToForm(
      form,
      makeResponse({
        siteFavicon: "/blob/fav-180.webp",
        siteFaviconVariants: favVariants,
        siteAvatar: "/blob/avatar-128.webp",
        siteAvatarVariants: avatarVariants,
      }),
    );

    expect(form.siteFaviconVariants).toEqual(favVariants);
    expect(form.siteAvatarVariants).toEqual(avatarVariants);
    const before = snapshotSettingsForm(form);
    const payload = buildSettingsUpdatePayload(form);
    expect(payload.siteFaviconVariants).toEqual(favVariants);
    expect(payload.siteAvatarVariants).toEqual(avatarVariants);

    form.siteFaviconVariants = {};
    expect(snapshotSettingsForm(form)).not.toBe(before);
    expect(buildSettingsUpdatePayload(form).siteFaviconVariants).toEqual({});
  });

  test("defaults blurhashEnabled to true and round-trips false override", () => {
    const form = createDefaultSettingsForm();
    expect(form.blurhashEnabled).toBe(true);

    applySettingsToForm(form, makeResponse({ blurhashEnabled: false }));
    expect(form.blurhashEnabled).toBe(false);
    const before = snapshotSettingsForm(form);
    expect(buildSettingsUpdatePayload(form).blurhashEnabled).toBe(false);

    form.blurhashEnabled = true;
    expect(snapshotSettingsForm(form)).not.toBe(before);
    expect(buildSettingsUpdatePayload(form).blurhashEnabled).toBe(true);
  });

  test("round-trips adminMenu through apply, snapshot, and update payload", () => {
    const form = createDefaultSettingsForm();
    expect(form.adminMenu).toBeNull();

    const menu = [
      { id: "dashboard", kind: "item" as const, visible: true },
      {
        id: "group:ops",
        kind: "group" as const,
        label: "运维",
        visible: true,
        collapsed: true,
        children: [{ id: "settings", kind: "item" as const, visible: true }],
      },
    ];
    applySettingsToForm(form, makeResponse({ adminMenu: menu }));
    expect(form.adminMenu).toEqual(menu);
    const before = snapshotSettingsForm(form);
    expect(buildSettingsUpdatePayload(form).adminMenu).toEqual(menu);

    form.adminMenu = null;
    expect(snapshotSettingsForm(form)).not.toBe(before);
    expect(buildSettingsUpdatePayload(form).adminMenu).toBeNull();
  });
});

describe("settings-form baseline and ensureSettingsSection", () => {
  test("stays clean when async sections backfill missing sections, keys, and nested sub-keys", () => {
    const form = createDefaultSettingsForm();
    applySettingsToForm(
      form,
      makeResponse({
        sections: {
          r2Cache: {
            html: { policy: "revalidate" },
          },
        },
      }),
    );

    recordSettingsBaseline(form);
    expect(hasSettingsFormChanges(form)).toBe(false);

    // Backfill an entirely missing section
    ensureSettingsSection(form, "turnstile", {
      enabled: false,
      siteKey: "",
      secretKey: "",
      hasSecretKey: false,
    });
    expect(hasSettingsFormChanges(form)).toBe(false);

    // Backfill missing nested sub-keys and sibling objects without clobbering existing values
    const r2Cache = ensureSettingsSection(form, "r2Cache", {
      html: { policy: "no-cache", maxAge: 0, sMaxAge: 0 },
      feeds: { policy: "public", maxAge: 300 },
    });
    expect(r2Cache.html).toEqual({ policy: "revalidate", maxAge: 0, sMaxAge: 0 });
    expect(r2Cache.feeds).toEqual({ policy: "public", maxAge: 300 });
    expect(hasSettingsFormChanges(form)).toBe(false);

    // Backfill an array default (must be cloned so mutating form never mutates baseline)
    const oauth = ensureSettingsSection<{ providers: Array<{ id: string; enabled: boolean }> }>(
      form,
      "oauthOidc",
      { providers: [{ id: "github", enabled: false }] },
    );
    expect(hasSettingsFormChanges(form)).toBe(false);

    oauth.providers[0]!.enabled = true;
    expect(hasSettingsFormChanges(form)).toBe(true);
  });

  test("marks form dirty when editing a field in a newly backfilled section and resets on re-capture", () => {
    const form = createDefaultSettingsForm();
    applySettingsToForm(form, makeResponse({ sections: {} }));
    recordSettingsBaseline(form);

    const turnstile = ensureSettingsSection(form, "turnstile", {
      enabled: false,
      siteKey: "",
    });
    expect(hasSettingsFormChanges(form)).toBe(false);

    turnstile.enabled = true;
    expect(hasSettingsFormChanges(form)).toBe(true);

    recordSettingsBaseline(form);
    expect(hasSettingsFormChanges(form)).toBe(false);
  });

  test("preserves dirty state when another section mounts or when user already added a section", () => {
    const form = createDefaultSettingsForm();
    applySettingsToForm(form, makeResponse({ sections: { comments: { cooldownSeconds: 30 } } }));
    recordSettingsBaseline(form);

    form.siteName = "Updated Rin";
    expect(hasSettingsFormChanges(form)).toBe(true);

    ensureSettingsSection(form, "friends", { autoAccept: false, noticeMd: "" });
    expect(hasSettingsFormChanges(form)).toBe(true);

    // Reset siteName to clean, then test adding a section before ensureSettingsSection runs
    form.siteName = "Rin";
    recordSettingsBaseline(form);
    expect(hasSettingsFormChanges(form)).toBe(false);

    form.sections.turnstile = { enabled: true };
    expect(hasSettingsFormChanges(form)).toBe(true);

    ensureSettingsSection(form, "turnstile", { enabled: false, siteKey: "" });
    expect(hasSettingsFormChanges(form)).toBe(true);
  });

  test("does not overwrite existing baseline values when a deleted key is refilled with its default", () => {
    const form = createDefaultSettingsForm();
    applySettingsToForm(form, makeResponse({ sections: { comments: { cooldownSeconds: 30 } } }));
    recordSettingsBaseline(form);

    delete form.sections.comments!.cooldownSeconds;
    const comments = ensureSettingsSection(form, "comments", { cooldownSeconds: 20 });
    expect(comments.cooldownSeconds).toBe(20);
    expect(hasSettingsFormChanges(form)).toBe(true);
  });

  test("works identically with Vue reactive proxy and raw form inside computed()", () => {
    const rawForm = createDefaultSettingsForm();
    const reactiveForm = reactive(rawForm);

    applySettingsToForm(reactiveForm, makeResponse({ sections: {} }));
    recordSettingsBaseline(reactiveForm);

    const hasChanges = computed(() => hasSettingsFormChanges(reactiveForm));
    expect(hasChanges.value).toBe(false);

    // Backfill via reactive proxy
    const storage = ensureSettingsSection(reactiveForm, "storage", {
      s3Region: "auto",
      s3ForcePathStyle: false,
    });
    expect(hasChanges.value).toBe(false);
    expect(hasSettingsFormChanges(rawForm)).toBe(false);

    // Backfill via raw form while baseline was recorded on reactive proxy
    ensureSettingsSection(rawForm, "friends", { autoAccept: false });
    expect(hasChanges.value).toBe(false);

    // Mutate via reactive proxy
    storage.s3ForcePathStyle = true;
    expect(hasChanges.value).toBe(true);
    expect(hasSettingsFormChanges(rawForm)).toBe(true);

    // Re-capture via raw form resets dirty state
    recordSettingsBaseline(rawForm);
    expect(hasSettingsFormChanges(reactiveForm)).toBe(false);
    expect(hasSettingsFormChanges(rawForm)).toBe(false);
  });

  test("buildSettingsUpdatePayload emits sparse diff when baseline is recorded", () => {
    const form = reactive(createDefaultSettingsForm());
    applySettingsToForm(
      form,
      makeResponse({
        corsOrigins: ["https://blog.example.com"],
        sections: {
          ai: { apiUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", hasApiKey: false },
          comments: { moderationMode: "auto" },
        },
      }),
    );
    recordSettingsBaseline(form);

    // Changing only adminMenu must omit corsOrigins, sections, and untouched fields
    form.adminMenu = [{ id: "builtin:entries", kind: "item", visible: true }];
    expect(buildSettingsUpdatePayload(form)).toEqual({
      adminMenu: [{ id: "builtin:entries", kind: "item", visible: true }],
    });

    // Changing one section includes only that section
    recordSettingsBaseline(form);
    const comments = ensureSettingsSection(form, "comments", { moderationMode: "auto" });
    comments.moderationMode = "manual";
    expect(buildSettingsUpdatePayload(form)).toEqual({
      sections: { comments: { moderationMode: "manual" } },
    });

    // Changing corsOriginsText includes corsOrigins
    recordSettingsBaseline(form);
    form.corsOriginsText = "https://blog.example.com\nhttps://admin.example.com";
    expect(buildSettingsUpdatePayload(form)).toEqual({
      corsOrigins: ["https://blog.example.com", "https://admin.example.com"],
    });

    // Without baseline, full payload is returned for backward compatibility
    const fresh = createDefaultSettingsForm();
    const full = buildSettingsUpdatePayload(fresh);
    expect("corsOrigins" in full).toBe(true);
    expect("sections" in full).toBe(true);
    expect("adminMenu" in full).toBe(true);
  });

  test("ignores whitespace-only edits to timezone and corsOriginsText without dirtying or sending empty PATCH", () => {
    const form = reactive(createDefaultSettingsForm());
    applySettingsToForm(
      form,
      makeResponse({
        corsOrigins: ["https://blog.example.com", "https://admin.example.com"],
        i18n: {
          defaultLocale: "zh-CN",
          enabledLocales: ["zh-CN", "en"],
          showUntranslatedInList: true,
          timezone: "Asia/Tokyo",
        },
      }),
    );
    const baselineSnap = recordSettingsBaseline(form);
    expect(hasSettingsFormChanges(form)).toBe(false);

    // Leading/trailing spaces and blank lines should NOT mark the form dirty or emit a payload
    form.timezone = "  Asia/Tokyo  ";
    form.corsOriginsText = "  https://blog.example.com  \n\n  https://admin.example.com\r\n   ";
    expect(snapshotSettingsForm(form)).toBe(baselineSnap);
    expect(hasSettingsFormChanges(form)).toBe(false);
    expect(buildSettingsUpdatePayload(form)).toEqual({});

    // Actual value change still marks dirty and emits only the changed field
    form.timezone = "UTC";
    expect(hasSettingsFormChanges(form)).toBe(true);
    expect(buildSettingsUpdatePayload(form)).toEqual({
      i18n: {
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN", "en"],
        showUntranslatedInList: true,
        timezone: "UTC",
      },
    });
  });
});

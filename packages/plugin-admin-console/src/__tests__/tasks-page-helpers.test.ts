import { describe, expect, test } from "bun:test";
import type { AdminTranslateFn } from "@openrin/admin-runtime";
import type { BackgroundJobDTO } from "@openrin/contracts";
import { jobDisplayTitle, translateTaskText } from "../admin/use-tasks-page.ts";

describe("tasks page i18n helpers", () => {
  const dict: Record<string, string> = {
    "adminSettings.mirrorNoticeStaleTitle": "静态页面缓存待刷新",
    "adminEntries.staleRendersTitle": "有 {{count}} 篇内容使用旧版渲染引擎生成",
    "adminSettings.mirrorTaskFull": "全量刷新静态缓存",
  };
  const t = ((key: string, params?: Record<string, string | number>) => {
    let val = dict[key];
    if (!val) return key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        val = val.replaceAll(`{{${k}}}`, String(v));
      }
    }
    return val;
  }) as unknown as AdminTranslateFn;

  test("translateTaskText translates dot-keys with interpolation params and falls back for plain text", () => {
    expect(translateTaskText("adminSettings.mirrorNoticeStaleTitle", t)).toBe("静态页面缓存待刷新");
    expect(translateTaskText("adminEntries.staleRendersTitle", t, { count: 3 })).toBe(
      "有 3 篇内容使用旧版渲染引擎生成",
    );
    expect(translateTaskText("Custom third-party notice", t)).toBe("Custom third-party notice");
    expect(translateTaskText("unknown.missingKey", t)).toBe("unknown.missingKey");
    expect(translateTaskText("", t)).toBe("");
  });

  test("jobDisplayTitle translates job title keys and falls back to type", () => {
    const job = {
      id: "j1",
      type: "mirror:sync",
      pluginId: "r2-mirror",
      title: "adminSettings.mirrorTaskFull",
      status: "running",
      phase: "full",
      permission: "site:manage",
      createdBy: null,
      dedupeKey: null,
      generation: 1,
      total: 1,
      completed: 0,
      skipped: 0,
      failed: 0,
      retryable: true,
      meta: {},
      errors: [],
      lastError: null,
      cacheScope: null,
      runAfter: null,
      startedAt: null,
      finishedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    } satisfies BackgroundJobDTO;

    expect(jobDisplayTitle(job, t)).toBe("全量刷新静态缓存");
    expect(jobDisplayTitle({ ...job, title: "" }, t)).toBe("mirror:sync");
  });
});

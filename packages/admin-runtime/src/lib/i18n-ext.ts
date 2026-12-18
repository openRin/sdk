import type { SupportedLocale } from "@openrin/contracts";
import type { AssertExactFlatKeys } from "@openrin/i18n";

const EN_EXT = {
  "adminModules.mod_admin_console": "Admin Console",
  "adminModules.mod_renderer_jsx": "JSX SSR Renderer",
  "adminModules.mod_themes": "Themes & Appearance",
  "adminModules.mod_modules": "Plugin Modules",
  "adminSettings.advancedSection": "Advanced & Security",
  "adminSettings.advancedToggleHint": "Cross-origin access and low-frequency options",
  "adminResource.searchPlaceholder": "Search…",
  "adminResource.allFilter": "All {label}",
  "adminResource.createTitle": "Create {label}",
  "adminResource.editTitle": "Edit {label}",
  "adminResource.deleteButton": "Delete",
  "adminResource.deleteConfirm": "Delete “{name}”? This action cannot be undone.",
  "adminResource.deleteSuccess": "Deleted successfully",
  "adminResource.createSuccess": "Created successfully",
  "adminResource.updateSuccess": "Updated successfully",
  "adminResource.actionDone": "Done",
  "adminResource.emptyState": "No records yet",
  "adminResource.pageInfo": "Page {page} / {total}",
  "adminResource.prevPage": "Previous",
  "adminResource.nextPage": "Next",
  "adminResource.yes": "Yes",
  "adminResource.no": "No",
  "adminResource.advancedOptions": "Advanced options",
} as const;

export type AdminExtKey = keyof typeof EN_EXT;

const ZH_CN_EXT = {
  "adminModules.mod_admin_console": "管理控制台",
  "adminModules.mod_renderer_jsx": "JSX 服务端渲染",
  "adminModules.mod_themes": "主题与外观",
  "adminModules.mod_modules": "插件模块",
  "adminSettings.advancedSection": "高级与安全",
  "adminSettings.advancedToggleHint": "跨域访问等低频安全配置",
  "adminResource.searchPlaceholder": "搜索…",
  "adminResource.allFilter": "全部{label}",
  "adminResource.createTitle": "新建{label}",
  "adminResource.editTitle": "编辑{label}",
  "adminResource.deleteButton": "删除",
  "adminResource.deleteConfirm": "确定要删除“{name}”吗？此操作不可撤销。",
  "adminResource.deleteSuccess": "已删除",
  "adminResource.createSuccess": "已创建",
  "adminResource.updateSuccess": "已更新",
  "adminResource.actionDone": "操作完成",
  "adminResource.emptyState": "暂无记录",
  "adminResource.pageInfo": "第 {page} / {total} 页",
  "adminResource.prevPage": "上一页",
  "adminResource.nextPage": "下一页",
  "adminResource.yes": "是",
  "adminResource.no": "否",
  "adminResource.advancedOptions": "高级选项",
} as const;

const ZH_TW_EXT = {
  "adminModules.mod_admin_console": "管理控制台",
  "adminModules.mod_renderer_jsx": "JSX 伺服端算繪",
  "adminModules.mod_themes": "佈景主題與外觀",
  "adminModules.mod_modules": "外掛模組",
  "adminSettings.advancedSection": "進階與安全",
  "adminSettings.advancedToggleHint": "跨來源存取等低頻安全設定",
  "adminResource.searchPlaceholder": "搜尋…",
  "adminResource.allFilter": "全部{label}",
  "adminResource.createTitle": "新增{label}",
  "adminResource.editTitle": "編輯{label}",
  "adminResource.deleteButton": "刪除",
  "adminResource.deleteConfirm": "確定要刪除「{name}」嗎？此操作無法復原。",
  "adminResource.deleteSuccess": "已刪除",
  "adminResource.createSuccess": "已建立",
  "adminResource.updateSuccess": "已更新",
  "adminResource.actionDone": "操作完成",
  "adminResource.emptyState": "暫無記錄",
  "adminResource.pageInfo": "第 {page} / {total} 頁",
  "adminResource.prevPage": "上一頁",
  "adminResource.nextPage": "下一頁",
  "adminResource.yes": "是",
  "adminResource.no": "否",
  "adminResource.advancedOptions": "進階選項",
} as const;

const JA_EXT = {
  "adminModules.mod_admin_console": "管理コンソール",
  "adminModules.mod_renderer_jsx": "JSX SSR レンダラー",
  "adminModules.mod_themes": "テーマと外観",
  "adminModules.mod_modules": "プラグインモジュール",
  "adminSettings.advancedSection": "詳細設定とセキュリティ",
  "adminSettings.advancedToggleHint": "クロスオリジン設定などの詳細オプション",
  "adminResource.searchPlaceholder": "検索…",
  "adminResource.allFilter": "すべての{label}",
  "adminResource.createTitle": "{label}を作成",
  "adminResource.editTitle": "{label}を編集",
  "adminResource.deleteButton": "削除",
  "adminResource.deleteConfirm": "「{name}」を削除しますか？この操作は元に戻せません。",
  "adminResource.deleteSuccess": "削除しました",
  "adminResource.createSuccess": "作成しました",
  "adminResource.updateSuccess": "更新しました",
  "adminResource.actionDone": "完了しました",
  "adminResource.emptyState": "レコードがありません",
  "adminResource.pageInfo": "{page} / {total} ページ",
  "adminResource.prevPage": "前へ",
  "adminResource.nextPage": "次へ",
  "adminResource.yes": "はい",
  "adminResource.no": "いいえ",
  "adminResource.advancedOptions": "詳細オプション",
} as const;

type _AssertZhCN = AssertExactFlatKeys<typeof EN_EXT, typeof ZH_CN_EXT>;
type _AssertZhTW = AssertExactFlatKeys<typeof EN_EXT, typeof ZH_TW_EXT>;
type _AssertJa = AssertExactFlatKeys<typeof EN_EXT, typeof JA_EXT>;

const ADMIN_I18N_EXT: Record<SupportedLocale, Record<AdminExtKey, string>> = {
  en: EN_EXT,
  "zh-CN": ZH_CN_EXT,
  "zh-TW": ZH_TW_EXT,
  ja: JA_EXT,
};

export function lookupAdminExtMessage(locale: SupportedLocale, key: string): string | undefined {
  const dict = ADMIN_I18N_EXT[locale] ?? ADMIN_I18N_EXT.en;
  return (dict as Record<string, string | undefined>)[key];
}

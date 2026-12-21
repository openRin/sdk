import type { AssertExactDictionary, DictionaryShape } from "../../types.ts";
import type { en_admin_tasks } from "../en/admin-tasks.ts";

const _zh_TW_admin_tasks = {
  adminTasks: {
    pillActive: "{{count}} 項進行中",
    pillAttention: "{{count}} 項待處理",
    runNow: "立即執行",
    cancel: "取消",
    retry: "重試",
    refresh: "重新整理",
    clearHistory: "清理歷史",
    clearHistoryConfirm: "清理目前權限範圍內所有已完成、失敗與已取消的歷史任務？",
    scheduledIn: "{{seconds}} 秒後自動執行",
    scheduledSoon: "即將執行",
    progressLabel: "{{done}} / {{total}}",
    tabTasks: "任務列表",
    tabCache: "快取與鏡像",
    filterAllStatuses: "全部",
    statusScheduled: "等待防抖",
    statusQueued: "排隊中",
    statusRunning: "執行中",
    statusCompleted: "已完成",
    statusFailed: "失敗",
    statusCancelled: "已取消",
    emptyTitle: "暫無背景任務",
    emptyDesc: "佇列任務與靜態快取重新整理進度會顯示在這裡。",
    cacheEmptyTitle: "快取狀態正常",
    cacheEmptyDesc: "目前沒有待處理的快取告警或重建提示。",
    detailTitle: "任務詳情",
    detailType: "類型",
    detailPlugin: "外掛",
    detailStatus: "狀態",
    detailProgress: "進度",
    detailDuration: "耗時",
    detailCacheScope: "快取範圍",
    detailErrors: "錯誤紀錄",
    viewDetails: "詳情",
    cancelledToast: "任務已取消",
    retriedToast: "已重新排隊",
    runNowToast: "已立即觸發執行",
    historyClearedToast: "已清理 {{count}} 筆歷史紀錄",
    actionFailed: "操作失敗",
    errSuperseded: "已被新任務取代",
    errCancelledByUser: "已由使用者取消",
    errTimedOut: "任務逾時或已中斷",
    close: "關閉",
  },
} as const;

type _AssertParity = AssertExactDictionary<typeof en_admin_tasks, typeof _zh_TW_admin_tasks>;

export const zh_TW_admin_tasks: DictionaryShape<typeof en_admin_tasks> = _zh_TW_admin_tasks;

import type { AssertExactDictionary, DictionaryShape } from "../../types.ts";
import type { en_admin_tasks } from "../en/admin-tasks.ts";

const _zh_CN_admin_tasks = {
  adminTasks: {
    pillActive: "{{count}} 项进行中",
    pillAttention: "{{count}} 项待处理",
    runNow: "立即执行",
    cancel: "取消",
    retry: "重试",
    refresh: "刷新",
    clearHistory: "清理历史",
    clearHistoryConfirm: "清理当前权限范围内所有已完成、失败和已取消的历史任务？",
    scheduledIn: "{{seconds}} 秒后自动执行",
    scheduledSoon: "即将执行",
    progressLabel: "{{done}} / {{total}}",
    tabTasks: "任务列表",
    tabCache: "缓存与镜像",
    filterAllStatuses: "全部",
    statusScheduled: "等待防抖",
    statusQueued: "排队中",
    statusRunning: "运行中",
    statusCompleted: "已完成",
    statusFailed: "失败",
    statusCancelled: "已取消",
    emptyTitle: "暂无后台任务",
    emptyDesc: "队列任务与静态缓存刷新进度会显示在这里。",
    cacheEmptyTitle: "缓存状态正常",
    cacheEmptyDesc: "当前没有待处理的缓存告警或重建提示。",
    detailTitle: "任务详情",
    detailType: "类型",
    detailPlugin: "插件",
    detailStatus: "状态",
    detailProgress: "进度",
    detailDuration: "耗时",
    detailCacheScope: "缓存范围",
    detailErrors: "错误记录",
    viewDetails: "详情",
    cancelledToast: "任务已取消",
    retriedToast: "已重新入队",
    runNowToast: "已立即触发执行",
    historyClearedToast: "已清理 {{count}} 条历史记录",
    actionFailed: "操作失败",
    errSuperseded: "已被新任务替代",
    errCancelledByUser: "已由用户取消",
    errTimedOut: "任务超时或被中断",
    close: "关闭",
  },
} as const;

type _AssertParity = AssertExactDictionary<typeof en_admin_tasks, typeof _zh_CN_admin_tasks>;

export const zh_CN_admin_tasks: DictionaryShape<typeof en_admin_tasks> = _zh_CN_admin_tasks;

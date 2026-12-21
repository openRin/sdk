import type { AssertExactDictionary, DictionaryShape } from "../../types.ts";
import type { en_admin_tasks } from "../en/admin-tasks.ts";

const _ja_admin_tasks = {
  adminTasks: {
    pillActive: "{{count}} 件実行中",
    pillAttention: "{{count}} 件の通知",
    runNow: "今すぐ実行",
    cancel: "キャンセル",
    retry: "再試行",
    refresh: "更新",
    clearHistory: "履歴を削除",
    clearHistoryConfirm: "表示可能な完了・失敗・キャンセル済みの履歴を削除しますか？",
    scheduledIn: "{{seconds}}秒後に自動実行",
    scheduledSoon: "まもなく実行",
    progressLabel: "{{done}} / {{total}}",
    tabTasks: "タスク一覧",
    tabCache: "キャッシュとミラー",
    filterAllStatuses: "すべて",
    statusScheduled: "待機中",
    statusQueued: "キュー待ち",
    statusRunning: "実行中",
    statusCompleted: "完了",
    statusFailed: "失敗",
    statusCancelled: "キャンセル",
    emptyTitle: "タスクはありません",
    emptyDesc: "キュータスクとキャッシュ更新の進捗がここに表示されます。",
    cacheEmptyTitle: "キャッシュは最新です",
    cacheEmptyDesc: "保留中のキャッシュ警告や再構築通知はありません。",
    detailTitle: "タスク詳細",
    detailType: "種別",
    detailPlugin: "プラグイン",
    detailStatus: "状態",
    detailProgress: "進捗",
    detailDuration: "所要時間",
    detailCacheScope: "キャッシュ範囲",
    detailErrors: "エラー履歴",
    viewDetails: "詳細",
    cancelledToast: "タスクをキャンセルしました",
    retriedToast: "再キューしました",
    runNowToast: "即時実行を開始しました",
    historyClearedToast: "{{count}} 件の履歴を削除しました",
    actionFailed: "操作に失敗しました",
    errSuperseded: "新しいタスクに置き換えられました",
    errCancelledByUser: "ユーザーによってキャンセルされました",
    errTimedOut: "タスクがタイムアウトまたは中断されました",
    close: "閉じる",
  },
} as const;

type _AssertParity = AssertExactDictionary<typeof en_admin_tasks, typeof _ja_admin_tasks>;

export const ja_admin_tasks: DictionaryShape<typeof en_admin_tasks> = _ja_admin_tasks;

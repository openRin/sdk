import type { AssertExactDictionary, DictionaryShape } from "../../types.ts";
import type { en_public } from "../en/public.ts";

const _ja_public = {
  nav: {
    home: "ホーム",
    admin: "管理画面",
  },
  entry: {
    backHome: "ホームへ戻る",
    notFoundTitle: "ページが見つかりません",
    notFoundDesc: "お探しのページは存在しません。",
    setupBannerTitle: "サイト未初期化",
    setupBannerAction: "セットアップ",
    copyCode: "コピー",
    copiedCode: "コピー完了",
    prevPage: "前へ",
    nextPage: "次へ",
    pageInfo: "{{page}} / {{totalPages}} ページ",
  },
  auth: {
    loginTitle: "管理画面にサインイン",
    username: "ユーザー名",
    password: "パスワード",
    signIn: "サインイン",
    signOut: "サインアウト",
    signingIn: "サインイン中...",
    orContinueWith: "または別の方法でサインイン",
    continueWithProvider: "{{provider}} で続行",
    setupTitle: "初期セットアップ",
    siteName: "サイト名",
    siteDescription: "サイトの説明",
    defaultLocale: "デフォルト言語",
    adminUsername: "管理者ログイン ID",
    adminUsernameHint:
      "ログイン専用です。半角英数字・アンダースコア（_）・ハイフン（-）のみ使用できます。",
    adminDisplayName: "表示名（任意・日本語可）",
    adminDisplayNameHint:
      "サイトの著者名として公開表示されます。空欄の場合はログイン ID が使われます。",
    adminPassword: "管理者パスワード（8文字以上）",
    createSite: "セットアップ完了",
    creating: "初期化中...",
  },
  common: {
    loading: "読み込み中...",
    error: "エラーが発生しました",
    darkMode: "ダークモード",
    lightMode: "ライトモード",
    language: "言語",
    cancel: "キャンセル",
    copy: "コピー",
    copied: "コピー完了",
    copyFailed: "コピーに失敗しました。手動でコピーしてください",
    openMenu: "メニューを開く",
    closeMenu: "メニューを閉じる",
    confirm: "確認",
    openInNewTab: "新しいタブで開く",
  },
} as const;

type _AssertParity = AssertExactDictionary<typeof en_public, typeof _ja_public>;

export const ja_public: DictionaryShape<typeof en_public> = _ja_public;

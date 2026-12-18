import type { AssertExactDictionary, DictionaryShape } from "../../types.ts";
import type { en_public } from "../en/public.ts";

const _zh_TW_public = {
  nav: {
    home: "首頁",
    admin: "管理後台",
  },
  entry: {
    backHome: "返回首頁",
    notFoundTitle: "找不到頁面",
    notFoundDesc: "您造訪的頁面不存在或已被移動。",
    setupBannerTitle: "站點尚未初始化",
    setupBannerAction: "前往初始化",
    copyCode: "複製",
    copiedCode: "已複製",
    prevPage: "上一頁",
    nextPage: "下一頁",
    pageInfo: "第 {{page}} 頁 / 共 {{totalPages}} 頁",
  },
  auth: {
    loginTitle: "登入管理後台",
    username: "使用者名稱",
    password: "密碼",
    signIn: "登入",
    signOut: "登出",
    signingIn: "登入中...",
    orContinueWith: "或使用其他方式登入",
    continueWithProvider: "使用 {{provider}} 登入",
    setupTitle: "初始化站點",
    siteName: "站點名稱",
    siteDescription: "站點簡介",
    defaultLocale: "預設語言",
    adminUsername: "管理員登入帳號",
    adminUsernameHint: "僅用於登入，支援英文字母、數字、底線（_）與連字號（-）。",
    adminDisplayName: "顯示名稱（可選，支援中文）",
    adminDisplayNameHint: "將作為站點作者名公開展示，留空則預設使用登入帳號。",
    adminPassword: "管理員密碼（至少 8 位）",
    createSite: "完成初始化",
    creating: "初始化中...",
  },
  common: {
    loading: "載入中...",
    error: "發生錯誤",
    darkMode: "深色模式",
    lightMode: "淺色模式",
    language: "語言",
    cancel: "取消",
    copy: "複製",
    copied: "已複製",
    copyFailed: "複製失敗，請手動複製",
    openMenu: "開啟選單",
    closeMenu: "關閉選單",
    confirm: "確認",
    openInNewTab: "在新分頁開啟",
  },
} as const;

type _AssertParity = AssertExactDictionary<typeof en_public, typeof _zh_TW_public>;

export const zh_TW_public: DictionaryShape<typeof en_public> = _zh_TW_public;

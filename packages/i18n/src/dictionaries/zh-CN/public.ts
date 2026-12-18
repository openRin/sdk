import type { AssertExactDictionary, DictionaryShape } from "../../types.ts";
import type { en_public } from "../en/public.ts";

const _zh_CN_public = {
  nav: {
    home: "首页",
    admin: "管理后台",
  },
  entry: {
    backHome: "返回首页",
    notFoundTitle: "页面未找到",
    notFoundDesc: "您访问的页面不存在或已被移动。",
    setupBannerTitle: "站点尚未初始化",
    setupBannerAction: "前往初始化",
    copyCode: "复制",
    copiedCode: "已复制",
    prevPage: "上一页",
    nextPage: "下一页",
    pageInfo: "第 {{page}} 页 / 共 {{totalPages}} 页",
  },
  auth: {
    loginTitle: "登录管理后台",
    username: "用户名",
    password: "密码",
    signIn: "登录",
    signOut: "退出登录",
    signingIn: "登录中...",
    orContinueWith: "或使用其他方式登录",
    continueWithProvider: "使用 {{provider}} 登录",
    setupTitle: "初始化站点",
    siteName: "站点名称",
    siteDescription: "站点简介",
    defaultLocale: "默认语言",
    adminUsername: "管理员登录账号",
    adminUsernameHint: "仅用于登录，支持英文字母、数字、下划线（_）和连字符（-）。",
    adminDisplayName: "显示名称（可选，支持中文）",
    adminDisplayNameHint: "将作为站点作者名公开展示，留空则默认使用登录账号。",
    adminPassword: "管理员密码（至少 8 位）",
    createSite: "完成初始化",
    creating: "初始化中...",
  },
  common: {
    loading: "加载中...",
    error: "发生错误",
    darkMode: "深色模式",
    lightMode: "浅色模式",
    language: "语言",
    cancel: "取消",
    copy: "复制",
    copied: "已复制",
    copyFailed: "复制失败，请手动复制",
    openMenu: "打开菜单",
    closeMenu: "关闭菜单",
    confirm: "确认",
    openInNewTab: "在新标签页打开",
  },
} as const;

type _AssertParity = AssertExactDictionary<typeof en_public, typeof _zh_CN_public>;

export const zh_CN_public: DictionaryShape<typeof en_public> = _zh_CN_public;

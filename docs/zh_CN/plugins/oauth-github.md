# GitHub OAuth

`@openrin/plugin-oauth-github`（插件 ID：`oauth-github`）为 OpenRin 应用提供 GitHub OAuth 第三方登录、自动创建或关联 `member` 账号以及管理后台 OAuth 配置区块。

## 用途与启用时机

- **何时启用**：需要让访客或协作者通过 GitHub 账号一键登录评论、互动或访问后台时启用。
- **锁定状态**：可选插件（`"locked": false`，`"defaultEnabled": true`），可在后台模块页随时开关，也可在 `rin.config.ts` 中移除。

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `oauth-github` |
| **Package** | `@openrin/plugin-oauth-github` |
| **目标入口** | `server`: `./src/server.ts`，`admin`: `./src/admin.ts` |
| **声明路由（`serverCapabilities.routes`）** | `/v1/auth/oauth` |
| **订阅事件（`serverCapabilities.events`）** | `admin:settings-sections` |
| **注入依赖（`inject`）** | `router` |

### 服务端 API 路由（`/v1/auth/oauth`）

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /v1/auth/oauth/providers` | 读取缓存（30 秒 TTL）的 GitHub OAuth 配置；当 `enabled && clientId && clientSecret` 时返回 `{ providers: [{ id: "github", name: "GitHub" }] }` |
| `GET /v1/auth/oauth/github?redirect=/path` | 生成防 CSRF `state` 并写入 10 分钟 HttpOnly Cookie（`rin_oauth_state`、`rin_oauth_redirect`，拒绝非站内相对路径跳转），重定向到 GitHub 授权页，回调地址为 `${origin}/api/v1/auth/oauth/github/callback` |
| `GET /v1/auth/oauth/github/callback` | 校验 `state`、换取 GitHub 用户资料：若 `oauth_accounts` 已存在则校验用户状态并签发 14 天 `rin_session` Cookie；否则在单次 `db.batch` 中自动创建 `role: "member"` 用户（用户名冲突自动附加随机后缀）、绑定 `oauth_accounts` 并登录，最后 302 回到原跳转路径 |

### 站点设置段（`admin:settings-sections`）

- **Section ID**：`oauth`
- **存储键**：`SETTING_KEYS.OAUTH_GITHUB`（`oauth.github`，非公开）
- **配置结构**：`{ enabled: boolean, clientId: string, clientSecret: string }`
- **安全特性**：前端读取时仅返回 `hasClientSecret: boolean`；保存时留空 `clientSecret` 自动保留原密钥，并通过 `afterWrite` 回调立即调用 `invalidateOAuthConfigCache(db)` 刷新缓存。

## 数据库表与迁移

无独立迁移。直接复用 `0000_kernel.sql` 中的 `users`、`oauth_accounts`、`sessions` 与 `site_settings` 表。

## 后台界面、设置与插槽贡献

- **插槽**：向 `settings:sections` 注册 `OAuthSettingsSection.vue`（ID：`oauth-github-settings`，`order: 55`），提供 GitHub OAuth 开关、Client ID、Client Secret 输入以及回调地址提示。
- **后台多语言文案**：通过 `admin.addMessages` 为 `en`、`zh-CN`、`zh-TW`、`ja` 注册模块名称 `adminModules.mod_oauth_github`。

## 其他插件如何扩展或集成

### 1. 在前端或自定义登录岛屿中动态检测 OAuth 提供商

```ts
const res = await fetch("/api/v1/auth/oauth/providers");
const { providers } = (await res.json()) as {
  providers: Array<{ id: string; name: string }>;
};

const hasGitHub = providers.some((p) => p.id === "github");
if (hasGitHub) {
  const redirect = encodeURIComponent(window.location.pathname + window.location.search);
  const loginHref = `/api/v1/auth/oauth/github?redirect=${redirect}`;
  // 渲染指向 loginHref 的登录按钮
}
```

### 2. 参考 `OAuthProvider` 接口实现更多第三方登录插件

`plugin-oauth-github` 在 `src/provider/provider.ts` 定义了标准的 `OAuthProvider` 契约，社区插件可以照此模式实现 Google、OIDC 或 Discord 登录并挂载到 `/v1/auth/oauth/<provider>`：

```ts
export interface OAuthProfile {
  providerUserId: string;
  username: string;
  displayName: string;
  email: string | null;
  avatarUrl: string | null;
  accessToken: string;
}

export interface OAuthProvider {
  readonly id: string;
  getAuthorizationUrl(redirectUri: string, state: string): string;
  exchangeCodeForProfile(code: string, redirectUri: string): Promise<OAuthProfile>;
}
```

## 源码目录结构

```text
packages/plugin-oauth-github/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts                       # Server 入口：注册 /v1/auth/oauth 与设置段
    ├── admin.ts                        # Admin 入口：注册 settings:sections 插槽与文案
    ├── provider/
    │   ├── provider.ts                 # OAuthProvider / OAuthProfile 接口
    │   └── github.ts                   # GitHub OAuth API 换取 Token 与用户信息
    ├── server/
    │   ├── oauth.ts                    # /providers, /github, /github/callback 路由
    │   ├── oauth-cache.ts              # Isolate 级 30 秒配置缓存与失效辅助
    │   └── settings.ts                 # createJsonSettingsSection("oauth") 配置段
    └── admin/
        └── OAuthSettingsSection.vue    # 后台设置页 GitHub OAuth 表单卡片
```

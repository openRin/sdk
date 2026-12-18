# GitHub OAuth

`@openrin/plugin-oauth-github`（插件 ID：`oauth-github`）是一个轻量级的 OAuth 提供商插件，通过 `auth.registerOAuthProvider(...)` 向 `@openrin/plugin-auth` 的通用 OAuth2 引擎注册 GitHub 登录，并在管理后台设置页提供 GitHub OAuth 配置卡片。

## 用途与启用时机

- **何时启用**：需要让访客或协作者通过 GitHub 账号一键登录、绑定账号或访问后台时启用。
- **锁定状态**：可选插件（`"locked": false`，`"defaultEnabled": true`），可在后台模块页随时开关，也可在 `rin.config.ts` 中移除。

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `oauth-github` |
| **Package** | `@openrin/plugin-oauth-github` |
| **目标入口** | `server`: `./src/server.ts`，`admin`: `./src/admin.ts` |
| **声明服务（`serverCapabilities.services`）** | `auth`（由 AOT 分发器在 `/v1/auth/*` 路由下自动激活） |
| **订阅事件（`serverCapabilities.events`）** | `admin:settings-sections` |
| **注入依赖（`inject`）** | `auth` |

### 服务端 API 路由（由 `@openrin/plugin-auth` 统一提供）

`oauth-github` 通过 `auth.registerOAuthProvider({ id: "github", ... })` 注册后，所有 HTTP 路由均由 `@openrin/plugin-auth` 的通用 OAuth2 引擎接管（挂载于 `/api` 前缀下）：

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /api/v1/auth/methods` | 启用并配置完成后自动包含 `{ id: "github", kind: "oauth", label: "GitHub", startUrl: "/api/v1/auth/oauth/github", linkUrl: "/api/v1/auth/oauth/github?intent=link", supportsLink: true }` |
| `GET /api/v1/auth/oauth/providers` | 返回所有已启用的 OAuth 提供商列表 `{ providers: [{ id: "github", name: "GitHub" }, ...] }` |
| `GET /api/v1/auth/oauth/github?redirect=/path` | 生成防 CSRF `state` Cookie 并重定向到 GitHub 授权页（支持 `?intent=link` 绑定当前已登录账号） |
| `GET /api/v1/auth/oauth/github/callback` | 校验 `state`、调用 `GitHubOAuthProvider` 换取用户信息、执行登录/自动创建 `member` 账号或绑定流程、签发 `rin_session` Cookie、触发 `auth:after-login` 并安全重定向 |

## GitHub OAuth App 配置

在 GitHub **Settings → Developer settings → OAuth Apps → New OAuth App** 中创建应用并填写以下地址：

| 配置项 | 值 |
| :--- | :--- |
| **Homepage URL** | `https://blog.example.com` |
| **Authorization callback URL** | `https://blog.example.com/api/v1/auth/oauth/github/callback` |

创建完成后获取 **Client ID** 与 **Client Secret**，前往管理后台设置页完成填写并启用：

- **后台配置入口**：`https://blog.example.com/admin/settings`

### 站点设置段（`admin:settings-sections`）

- **Section ID**：`oauth`（与其它同属 `oauth` 分段的提供商插件浅合并，互不覆盖）
- **存储键**：`SETTING_KEYS.OAUTH_GITHUB`（`oauth.github`，非公开）
- **配置结构**：`{ enabled: boolean, clientId: string, clientSecret: string }`
- **安全特性**：前端读取时仅返回 `hasClientSecret: boolean`；保存时留空 `clientSecret` 自动保留原密钥，并通过 `afterWrite` 回调立即调用 `invalidateOAuthConfigCache(db)` 刷新缓存。

## 数据库表与迁移

无独立迁移。直接复用 `0000_kernel.sql` 中的 `users`、`oauth_accounts`、`sessions` 与 `site_settings` 表。

## 后台界面、设置与插槽贡献

- **插槽**：向 `settings:sections` 注册 `OAuthSettingsSection.vue`（ID：`oauth-github-settings`，`order: 55`），提供 GitHub OAuth 开关、Client ID、Client Secret 输入以及回调地址提示。
- **后台多语言文案**：通过 `admin.addMessages` 为 `en`、`zh-CN`、`zh-TW`、`ja` 注册模块名称 `adminModules.mod_oauth_github`。

## 其他插件如何扩展或集成

### 1. 在前端或自定义登录岛屿中动态发现登录方式

```ts
const res = await fetch("/api/v1/auth/methods");
const { methods } = (await res.json()) as {
  methods: Array<{ id: string; kind: string; label: string; startUrl?: string }>;
};

const github = methods.find((m) => m.id === "github");
if (github?.startUrl) {
  const redirect = encodeURIComponent(window.location.pathname + window.location.search);
  const loginHref = `${github.startUrl}?redirect=${redirect}`;
  // 渲染指向 loginHref 的登录按钮
}
```

### 2. 按相同模式编写其他 OAuth2/OIDC 提供商插件

直接从 `@openrin/plugin-kernel/server` 导入 `OAuthProvider` 与 `OAuthProfile`：

1. 实现 `OAuthProvider` 接口（`id`、`getAuthorizationUrl`、`exchangeCodeForProfile`）。
2. 在 `defineServerPlugin` 中注入 `["auth"]` 并调用 `ctx.onDispose(auth.registerOAuthProvider({ ... }))`。
3. 在 `rin.plugin.json` 的 `serverCapabilities` 中声明 `"services": ["auth"]`，并可按需在 `id: "oauth"` 设置段下追加独立配置卡片。

## 源码目录结构

```text
packages/plugin-oauth-github/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts                       # 轻量 Server 入口：注册 GitHub OAuth 提供商与设置段
    ├── admin.ts                        # Admin 入口：注册 settings:sections 插槽与文案
    ├── provider/
    │   └── github.ts                   # GitHub OAuthProvider 实现
    ├── server/
    │   ├── oauth-cache.ts              # Isolate 级 30 秒配置缓存与失效辅助
    │   └── settings.ts                 # createJsonSettingsSection("oauth") 配置段
    └── admin/
        └── OAuthSettingsSection.vue    # 后台设置页 GitHub OAuth 表单卡片
```

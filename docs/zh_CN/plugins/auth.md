# 认证与用户权限

`@openrin/plugin-auth`（插件 ID：`auth`，锁定启用）提供边缘会话认证（Cookie/JWT）、PAT 令牌、通用 OAuth2 引擎、可扩展 RBAC 角色与用户管理。

> [!TIP]
> **快速导航**
> - 想直接配置 GitHub / Google / Microsoft / OIDC 登录（无需写代码）→ 前往独立插件 [通用 OAuth2 / OIDC 登录](/ecosystem/plugin-oauth-oidc)
> - 想编写自定义 OAuth 提供商或登录方式 → 查看下方「注册自定义登录方式或 OAuth2/OIDC 提供商」
> - 想保护插件路由或注册自定义角色 → 查看下方「注册自定义用户角色与 RBAC 权限」
> - 想查阅 5 组完整 REST API 与表结构 → 展开页面底部折叠参考区


## 界面预览

![用户与角色管理页：账户状态、角色分配与创建入口](/screenshots/plugin-auth-admin.webp)

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `auth` |
| **Package** | `@openrin/plugin-auth` |
| **锁定状态** | `"locked": true`、`"defaultEnabled": true` |
| **目标入口** | `server`: `./src/server.ts`，`admin`: `./src/admin.ts` |
| **声明路由（`serverCapabilities.routes`）** | `/v1/auth`、`/v1/auth/oauth`、`/v1/tokens`、`/v1/users`、`/v1/setup` |
| **消费服务（`inject`）** | 必选：`router`、`auth`；可选：`cron`（注册 `auth:prune-sessions` 清理过期会话） |
| **触发事件** | `auth:after-login`、`user:after-create`、`user:after-role-change`、`user:before-delete`（`bail` 拦截事件） |
| **声明表（`ownedTables`）** | `users`、`oauth_accounts`、`sessions`、`api_tokens` |

## 其他插件如何扩展或集成

### 1. 注册自定义登录方式或 OAuth2/OIDC 提供商

> [!NOTE]
> 若仅需接入主流 OAuth2/OIDC 提供商（GitHub、Google、Microsoft、Discord、GitLab、Authentik、Keycloak 等），优先安装独立插件 [通用 OAuth2 / OIDC 登录](/ecosystem/plugin-oauth-oidc) 在后台界面配置；以下示例面向**代码级自定义扩展**。

注入 `auth` 服务后，可通过 `auth.registerOAuthProvider(...)` 注册自定义 OAuth2/OIDC 提供商（自动接入 `/v1/auth/oauth/:provider`、`/v1/auth/oauth/providers` 与 `/v1/auth/methods`），或通过 `auth.registerMethod(...)` 注册非 OAuth 登录方式（如 Passkey、Magic Link）：

```ts
import { defineServerPlugin, type OAuthProvider } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "oauth-custom",
  inject: { required: ["auth"] },
  apply(ctx) {
    const auth = ctx.require("auth");
    ctx.onDispose(
      auth.registerOAuthProvider({
        id: "google",
        name: "Google",
        kind: "oidc",
        icon: "globe",
        order: 20,
        isEnabled: ({ env }) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
        createProvider: ({ env }): OAuthProvider | null => {
          if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
          return {
            id: "google",
            getAuthorizationUrl(redirectUri, state) {
              /* ... */
              return `https://accounts.google.com/o/oauth2/v2/auth?...`;
            },
            async exchangeCodeForProfile(code, redirectUri) {
              /* ... */
              return {
                providerUserId: "...",
                username: "...",
                displayName: "...",
                email: null,
                avatarUrl: null,
                accessToken: "...",
              };
            },
          };
        },
      }),
    );
  },
});
```

请在插件 `rin.plugin.json` 中声明 `"services": ["auth"]`，使 AOT 分发器在 `/v1/auth/*` 路径自动激活该插件，同时对公开读路径保持零开销。若实现非 OAuth 登录端点，可复用 `@openrin/server/auth` 的 `issueUserSession`、`resolveOrCreateExternalAccount` 与 `unlinkExternalAccount`。

### 2. 注册自定义用户角色与 RBAC 权限

通过 `auth.registerRole(...)` 注册自定义角色（支持 `inherits` 继承与多语言 `i18n`），并配合 `auth.registerRolePermissions(...)` 与 `requirePermission` 保护路由：

```ts
import { Router } from "@openrin/contracts/router";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";

export default defineServerPlugin({
  id: "editorial-roles",
  inject: { required: ["auth", "router"] },
  apply(ctx) {
    const auth = ctx.require("auth");
    ctx.onDispose(
      auth.registerRole({
        id: "moderator",
        name: "Moderator",
        description: "可审核社区内容",
        i18n: { "zh-CN": { name: "版主" } },
        inherits: "author",
        permissions: ["comments:moderate"],
        order: 25,
      }),
    );
    ctx.onDispose(
      auth.registerRolePermissions({
        admin: ["comments:moderate"],
      }),
    );

    const app = new Router<ServerEnv>();
    app.post("/:id/approve", requirePermission("comments:moderate"), (c) => c.json({ ok: true }));
    ctx.onDispose(ctx.require("router").route("/v1/moderation", app));
  },
});
```

请在插件 `rin.plugin.json` 中声明 `"services": ["roles"]`，确保冷启动 Isolate 在 `requirePermission` 校验前先激活全部自定义角色与权限。

### 3. 通过 `user:before-delete` 阻止删除仍持有资源的账号

执行 `DELETE /v1/users/:id` 时，`plugin-auth` 会派发 `kernel.events.bail("user:before-delete", { userId, db })`。返回 `{ blocked: true, messageKey }` 即可中止删除并返回 HTTP `409`：

```ts
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "projects",
  apply(ctx) {
    ctx.on("user:before-delete" as never, async (payload: { userId: number; db: D1Database }) => {
      const row = await payload.db
        .prepare("SELECT 1 FROM projects WHERE owner_id = ? LIMIT 1")
        .bind(payload.userId)
        .first();
      if (row) {
        return { blocked: true, messageKey: "users.cannotDeleteOwner" };
      }
      return undefined;
    });
  },
});
```

请在对应插件的 `rin.plugin.json` 中将 `"user:before-delete"` 加入 `serverCapabilities.events`。

## 后台界面、路由与插槽贡献

| 类型 | 注册项 | 路径 / 插槽 | 权限 / 排序 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| 根路由（无外壳） | `login` | `/login` | 公开 | 用户名密码登录页（自动发现已启用的登录方式并支持 `login:methods` 插槽） |
| 根路由（无外壳） | `setup` | `/setup` | 公开 | 首次启动向导页（支持 ASCII 登录账号与可选中文/Unicode 显示名称） |
| 后台路由 & 导航 | `users` | `/users` | `adminOnly: true`，`system` / `15` | 用户列表、新建、角色/状态编辑与删除 |
| 后台路由 & 导航 | `tokens` | `/tokens` | 登录用户，`system` / `20` | PAT 令牌管理与批量吊销 |
| 后台路由 | `profile` | `/profile` | 登录用户 | 独立个人资料与安全页（默认只读渐进式披露，支持 `profile:sections` 插槽） |
| 插槽 | `auth-user-footer` | `sidebar:footer` | `order: 10` | 侧边栏底部当前用户卡片，点击跳转 `/profile` 并提供退出按钮 |

## 参考：REST API、表结构与源码目录

<details>
<summary>展开 5 组完整服务端 REST API 路由表（<code>/v1/auth</code>、<code>oauth</code>、<code>tokens</code>、<code>users</code>、<code>setup</code>）</summary>

#### 1. 认证、登录方式、角色与绑定（`/v1/auth`）

| 方法与路径 | 权限 / 限流 | 说明 |
| :--- | :--- | :--- |
| `POST /v1/auth/login` | 限流 `60次/60秒`（`auth:login`） | 密码登录（`mode: "cookie"` 签发 14 天 HttpOnly `rin_session` 与非 HttpOnly `rin_logged_in=1`；`mode: "token"` 签发 15 分钟 JWT + 14 天 Refresh Token）；自动升级旧哈希并触发 `auth:after-login` |
| `POST /v1/auth/refresh` | 限流 `60次/60秒`（`auth:refresh`） | 轮换 `refreshToken` 并签发新 Access Token |
| `POST /v1/auth/logout` | 公开 | 吊销当前 Session、清理 Isolate 认证缓存并清除 `rin_session` 与 `rin_logged_in` Cookie |
| `GET /v1/auth/me` | `requireAuth` | 返回 `{ user, authMode, permissions }` |
| `PATCH /v1/auth/profile` | `requireAuth` | 修改昵称、邮箱、头像（允许以 `/` 开头的相对路径或 `http(s)://`）及密码；修改昵称/头像时递增 `cacheEpoch` |
| `GET /v1/auth/methods` | 公开 | 评估所有已注册 `AuthMethodDefinition`，按 `order` 返回 `{ passwordEnabled: true, methods }` |
| `GET /v1/auth/roles` | `requireAuth` | 返回 `{ items }`，列出全部内置与自定义角色及权限 |
| `GET /v1/auth/identities` | `requireAuth` | 返回 `{ hasPassword, items }`，列出当前用户绑定的外部账号 |
| `DELETE /v1/auth/identities/:provider` | `requireAuth` | 解绑外部账号；未设密码且为唯一绑定方式时返回 `400` 防止锁定 |

#### 2. 通用 OAuth2 引擎（`/v1/auth/oauth`）

任何通过 `auth.registerOAuthProvider(...)` 注册的 OAuth2/OIDC 提供商都会自动复用以下路由：

| 方法与路径 | 权限 | 说明 |
| :--- | :--- | :--- |
| `GET /v1/auth/oauth/providers` | 公开 | 返回全部已启用 OAuth 提供商 `{ providers: [{ id, name }] }` |
| `GET /v1/auth/oauth/:provider` | 公开（`?intent=link` 需登录） | 生成防 CSRF `state` 并写入 10 分钟 HttpOnly Cookie（`rin_oauth_state`、`rin_oauth_redirect`、`rin_oauth_intent`），重定向授权页 |
| `GET /v1/auth/oauth/:provider/callback` | 公开（绑定需登录） | 校验 `state`、调用 `provider.exchangeCodeForProfile`、执行登录/自动注册或账号绑定（冲突返回 `409`），签发 Session Cookie、触发 `auth:after-login` 并安全跳回 |

#### 3. 个人访问令牌（`/v1/tokens`）

均要求 `requireAuth` 与 `cacheScopeMiddleware("none")`：

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /v1/tokens` | 列出当前用户的全部 PAT（不返回明文） |
| `POST /v1/tokens` | 创建 `rin_pat_` 前缀令牌（按用户内名称不区分大小写判重，返回一次性明文 `token`） |
| `POST /v1/tokens/batch` | 批量吊销令牌（管理员可删任意，非管理员仅限本人） |
| `DELETE /v1/tokens/:id` | 删除指定令牌并刷新 Isolate 认证缓存 |

#### 4. 用户管理（`/v1/users`）

均要求 `requirePermission("users:manage")`：

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /v1/users` | 列出所有用户（按 `id ASC`） |
| `POST /v1/users` | 创建用户，支持任意已注册角色（未注册返回 `400`，重名返回 `409 users.usernameExists`） |
| `PATCH /v1/users/:id` | 更新资料、角色、状态或重置密码；禁止降级/禁用最后一个活跃管理员（`users.cannotDowngradeLastAdmin`） |
| `DELETE /v1/users/:id` | 删除用户；禁止自删与删除最后一个活跃管理员，并先派发 `user:before-delete` bail 钩子 |

#### 5. 站点初始化引导（`/v1/setup`）

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /v1/setup/status` | 返回 `{ initialized, embeddedAdminEnabled }`（受 `RIN_DISABLE_EMBEDDED_ADMIN` 控制） |
| `POST /v1/setup` | 首次初始化：自动执行待处理 D1 迁移、创建首个 `admin` 账号、写入 `site_settings` 与签名密钥并登录；已初始化时返回 `409 setup.alreadyInitialized` |

</details>

<details>
<summary>展开数据库表结构（<code>0000_kernel.sql</code>）</summary>

核心表由 `@openrin/db` 的 `0000_kernel.sql` 创建，在 `server.ts` 中由 `auth` 声明为 `ownedTables`：

- **`users`**：`id`, `username`（唯一）, `display_name`, `email`, `avatar_url`, `password_hash`, `role`（`admin` / `author` / `member` 或插件自定义角色 ID）, `status`（`active` / `disabled`）, `created_at`, `updated_at`
- **`oauth_accounts`**：`id`, `user_id`（外键级联删除）, `provider`, `provider_user_id`（与 `provider` 联合唯一）, `access_token_enc`, `created_at`
- **`sessions`**：`id`（UUID）, `user_id`, `token_hash`（SHA-256 唯一）, `refresh_token_hash`, `mode`, `user_agent`, `ip_address`, `expires_at`, `revoked_at`, `created_at`
- **`api_tokens`**：`id`, `user_id`, `name`, `token_hash`（SHA-256 唯一）, `prefix`, `scopes_json`, `last_used_at`, `expires_at`, `created_at`

</details>

<details>
<summary>展开源码目录结构</summary>

```text
packages/plugin-auth/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts                  # Server 插件入口：懒加载路由 + Cron 清理
    ├── admin.ts                   # Admin 插件入口：登录/引导/用户/令牌页面与侧栏页脚
    ├── server/
    │   ├── auth.ts                # /v1/auth 路由（login / refresh / logout / me / profile）
    │   ├── auth-methods.ts        # /v1/auth/{methods,identities,roles} 路由
    │   ├── auth-session.ts        # 委托 @openrin/server/auth 签发会话与升级密码哈希
    │   ├── oauth.ts               # 通用 OAuth2 引擎（/v1/auth/oauth/*）
    │   ├── setup.ts               # /v1/setup 状态检查与首次初始化
    │   ├── tokens.ts              # /v1/tokens PAT 令牌 CRUD 与批量删除
    │   └── users.ts               # /v1/users 用户 CRUD、动态角色校验与 user:before-delete 钩子
    └── admin/
        ├── api.ts
        ├── LoginPage.vue
        ├── ProfileIdentitiesSection.vue
        ├── ProfilePage.vue
        ├── ProfilePasswordCard.vue
        ├── SetupPage.vue
        ├── SidebarUserFooter.vue
        ├── TokensPage.vue
        ├── UsersPage.vue
        ├── use-tokens-page.ts
        └── use-users-page.ts
```

</details>

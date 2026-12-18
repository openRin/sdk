# 认证与用户权限

`@openrin/plugin-auth`（插件 ID：`auth`）提供完整的边缘身份认证、会话管理（HttpOnly Cookie 与短期 JWT + Refresh Token 轮换）、个人访问令牌（PAT，`rin_pat_*`）、多角色用户管理、首次部署初始化引导以及定时过期会话清理。

## 用途与启用时机

- **何时启用**：任何需要管理员后台、用户登录、API Token 或 RBAC 权限控制的应用都必须启用。
- **锁定状态**：在 `rin-plugin.json` 中标记为 `"locked": true`、`"defaultEnabled": true`。

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `auth` |
| **Package** | `@openrin/plugin-auth` |
| **目标入口** | `server`: `./src/server.ts`，`admin`: `./src/admin.ts` |
| **声明路由（`serverCapabilities.routes`）** | `/v1/auth`、`/v1/tokens`、`/v1/users`、`/v1/setup` |
| **消费服务（`inject`）** | 必选：`router`；可选：`cron`（注册 `auth:prune-sessions` 清理过期会话） |
| **触发事件** | `user:before-delete`（`bail` 拦截事件，在删除用户前允许其他插件阻止删除） |
| **声明表（`ownedTables`）** | `users`、`oauth_accounts`、`sessions`、`api_tokens` |

### 服务端 API 路由

#### 认证与个人资料（`/v1/auth`）

| 方法与路径 | 权限 / 限流 | 说明 |
| :--- | :--- | :--- |
| `POST /v1/auth/login` | 限流 `60次/60秒`（`auth:login`） | 密码登录（支持 `mode: "cookie"` 签发 14 天 `rin_session` Cookie，或 `mode: "token"` 签发 15 分钟 JWT + 14 天 Refresh Token）；自动将旧哈希升级为最新 KDF 格式 |
| `POST /v1/auth/refresh` | 限流 `60次/60秒`（`auth:refresh`） | 轮换 `refreshToken` 并签发新 Access Token |
| `POST /v1/auth/logout` | 公开 | 吊销当前 Session、清理 Isolate 认证缓存并删除 `rin_session` Cookie |
| `GET /v1/auth/me` | `requireAuth` | 返回当前登录用户信息与 `authMode`（`cookie` / `bearer` / `pat`） |
| `PATCH /v1/auth/profile` | `requireAuth` | 修改当前用户昵称、邮箱、头像（仅允许 `/blob/` 或 `http(s)://`）及密码；修改昵称/头像时自动递增 `cacheEpoch` |

#### 个人访问令牌（`/v1/tokens`）

均要求 `requireAuth`，且设置 `cacheScopeMiddleware("none")`：

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /v1/tokens` | 列出当前用户的全部 PAT（不返回明文） |
| `POST /v1/tokens` | 创建 `rin_pat_` 前缀令牌（按用户内名称不区分大小写判重，返回一次性明文 `token`） |
| `POST /v1/tokens/batch` | 批量吊销令牌（管理员可删任意，非管理员仅限本人） |
| `DELETE /v1/tokens/:id` | 删除指定令牌并刷新 Isolate 认证缓存 |

#### 用户管理（`/v1/users`）

均要求 `requirePermission("users:manage")`：

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /v1/users` | 列出所有用户（按 `id ASC`） |
| `POST /v1/users` | 创建用户（用户名冲突返回 `409 users.usernameExists`） |
| `PATCH /v1/users/:id` | 更新用户资料、角色、状态或重置密码；禁止降级或禁用最后一个活跃管理员（`users.cannotDowngradeLastAdmin`） |
| `DELETE /v1/users/:id` | 删除用户；禁止自删与删除最后一个活跃管理员，并先派发 `user:before-delete` bail 钩子 |

#### 站点初始化引导（`/v1/setup`）

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /v1/setup/status` | 返回 `{ initialized, embeddedAdminEnabled }`（受 `RIN_DISABLE_EMBEDDED_ADMIN` 控制） |
| `POST /v1/setup` | 首次初始化：自动执行待处理 D1 迁移、创建首个 `admin` 账号、写入基础 `site_settings` 与签名密钥并直接登录；已初始化时返回 `409 setup.alreadyInitialized` |

## 数据库表与迁移

核心表由 `@openrin/db` 的 `0000_kernel.sql` 创建（在 `server.ts` 中由 `auth` 声明为 `ownedTables`）：

- **`users`**：`id`, `username`（唯一）, `display_name`, `email`, `avatar_url`, `password_hash`, `role`（`admin` / `author` / `member`）, `status`（`active` / `disabled`）, `created_at`, `updated_at`
- **`oauth_accounts`**：`id`, `user_id`（外键级联删除）, `provider`, `provider_user_id`（与 `provider` 联合唯一）, `access_token_enc`, `created_at`
- **`sessions`**：`id`（UUID）, `user_id`, `token_hash`（SHA-256 唯一）, `refresh_token_hash`, `mode`, `user_agent`, `ip_address`, `expires_at`, `revoked_at`, `created_at`
- **`api_tokens`**：`id`, `user_id`, `name`, `token_hash`（SHA-256 唯一）, `prefix`, `scopes_json`, `last_used_at`, `expires_at`, `created_at`

## 后台界面、路由与插槽贡献

| 类型 | 注册项 | 路径 / 插槽 | 权限 / 排序 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| 根路由（无外壳） | `login` | `/login` | 公开 | 用户名密码登录页（同时自动展示已启用的 OAuth 登录入口） |
| 根路由（无外壳） | `setup` | `/setup` | 公开 | 首次启动向导页 |
| 后台路由 & 导航 | `users` | `/users` | `adminOnly: true`，`system` / `15` | 用户列表、新建、角色/状态编辑与删除 |
| 后台路由 & 导航 | `tokens` | `/tokens` | 登录用户，`system` / `20` | PAT 令牌管理与批量吊销 |
| 插槽 | `auth-user-footer` | `sidebar:footer` | `order: 10` | 侧边栏底部当前用户卡片，内含 `ProfileDialog.vue` 个人资料/改密弹窗与退出按钮 |

## 其他插件如何扩展或集成

### 1. 保护路由与校验自定义权限

`@openrin/server` 的全局认证中间件 `resolveAuthMiddleware` 会自动解析 Cookie、JWT Bearer 或 `rin_pat_*` 令牌并写入 `c.get("user")`。业务插件可直接复用 `@openrin/server/auth` 中间件，并配合 `@openrin/core` 的 `registerRolePermissions` 扩展权限：

```ts
import { Router } from "@openrin/contracts/router";
import { registerRolePermissions } from "@openrin/core";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requireAuth, requirePermission } from "@openrin/server/auth";

registerRolePermissions({
  admin: ["tickets:manage"],
  author: ["tickets:create"],
});

export default defineServerPlugin({
  id: "tickets",
  inject: { required: ["router"] },
  apply(ctx) {
    const router = ctx.require("router");
    const app = new Router<ServerEnv>();

    app.get("/mine", requireAuth, (c) => {
      const user = c.get("user")!;
      return c.json({ userId: user.id });
    });

    app.delete("/:id", requirePermission("tickets:manage"), (c) => {
      return c.json({ ok: true });
    });

    ctx.onDispose(router.route("/v1/tickets", app));
  },
});
```

### 2. 通过 `user:before-delete` 阻止删除仍持有资源的账号

当管理员尝试 `DELETE /v1/users/:id` 时，`plugin-auth` 会执行 `kernel.events.bail("user:before-delete", { userId, db })`。若插件返回 `{ blocked: true, messageKey }`，删除操作将中止并返回 HTTP `409`：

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

> 记得在对应插件的 `rin-plugin.json` 中将 `"user:before-delete"` 加入 `serverCapabilities.events`，确保 AOT 分发表在删除用户时激活你的插件。

## 源码目录结构

```text
packages/plugin-auth/
├── package.json
├── rin-plugin.json
└── src/
    ├── server.ts                  # Server 插件入口：懒加载路由 + Cron 清理
    ├── admin.ts                   # Admin 插件入口：登录/引导/用户/令牌页面与侧栏页脚
    ├── server/
    │   ├── auth.ts                # /v1/auth 路由（login / refresh / logout / me / profile）
    │   ├── auth-session.ts        # Cookie/JWT 签发与密码 KDF 自动升级
    │   ├── setup.ts               # /v1/setup 状态检查与首次初始化
    │   ├── tokens.ts              # /v1/tokens PAT 令牌 CRUD 与批量删除
    │   └── users.ts               # /v1/users 用户 CRUD 与 user:before-delete 钩子
    └── admin/
        ├── api.ts
        ├── LoginPage.vue
        ├── ProfileDialog.vue
        ├── SetupPage.vue
        ├── SidebarUserFooter.vue
        ├── TokensPage.vue
        ├── UsersPage.vue
        ├── use-tokens-page.ts
        └── use-users-page.ts
```

# Turnstile 人机验证

`@openrin/plugin-turnstile`（插件 ID：`turnstile`）以微内核 DI 服务（`turnstile`）的形式提供 Cloudflare Turnstile 服务端 Siteverify 校验与管理后台配置界面，供评论、友链申请、联系表单或任意公开提交接口复用。

## 用途与启用时机

- **何时启用**：当应用包含公开匿名表单（评论、提交、反馈等）且需要防机器人验证时启用。
- **锁定状态**：可选插件（`"locked": false`，`"defaultEnabled": true`）；禁用或未配置 Site Key / Secret Key 时，校验逻辑会自动静默跳过。

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `turnstile` |
| **Package** | `@openrin/plugin-turnstile` |
| **目标入口** | `server`: `./src/server.ts`，`admin`: `./src/admin.ts` |
| **声明路由（`serverCapabilities.routes`）** | `[]`（无独立 HTTP 路由） |
| **订阅事件（`serverCapabilities.events`）** | `admin:settings-sections` |
| **提供服务（`serverCapabilities.providesServices`）** | `["turnstile"]` |

### 提供的 DI 服务：`TurnstileService`

通过模块增强写入 `@openrin/plugin-kernel` 的 `Services["turnstile"]`：

```ts
export interface StoredTurnstilePublic {
  enabled: boolean;
  siteKey: string;
}

export interface TurnstileService {
  verify(
    db: RinDatabase,
    token: string | undefined,
    remoteIp: string | undefined,
    bypassForAdmin: boolean,
    fetchFn?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  ): Promise<void>;

  verifyWithConfig(
    pub: StoredTurnstilePublic,
    secret: string,
    token: string | undefined,
    remoteIp: string | undefined,
    fetchFn?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  ): Promise<void>;
}
```

- `verify(...)`：自动从 `site_settings` 读取 `turnstile.public` 与 `turnstile.secret`；若 `bypassForAdmin === true` 或未启用/密钥不完整则直接放行。
- `verifyWithConfig(...)`：直接复用路由已在 `db.batch` 中预读的配置，省去一次 D1 往返；向 `https://challenges.cloudflare.com/turnstile/v0/siteverify` 发起校验，失败时抛出本地化 `AppError`（`turnstile.required`、`turnstile.unavailable`、`turnstile.failed`，HTTP `400`）。

### 站点设置段（`admin:settings-sections`）

- **Section ID**：`turnstile`
- **存储键**：
  - `SETTING_KEYS.TURNSTILE_PUBLIC`（`turnstile.public`，`isPublic: true`）：`{ enabled: boolean, siteKey: string }`，并自动映射到公开 `PublicSiteConfig.turnstileSiteKey`；
  - `SETTING_KEYS.TURNSTILE_SECRET`（`turnstile.secret`，`isPublic: false`）：Secret Key 字符串（仅当表单非空时更新，读取时仅返回 `hasSecretKey: boolean`）。

## 数据库表与迁移

无独立数据库表或迁移；配置存储于内核 `site_settings` 表。

## 后台界面、设置与插槽贡献

- **设置插槽**：向 `settings:sections` 挂载 `TurnstileSettingsSection.vue`（ID：`turnstile-settings`，`order: 50`），提供启用开关、Site Key 与 Secret Key 表单。
- **后台多语言文案**：通过 `admin.addMessages` 注册 `adminModules.mod_turnstile`（`en` / `zh-CN` / `zh-TW` / `ja`）。

### Cloudflare Turnstile 域名白名单与后台配置

在 Cloudflare Dashboard **Turnstile → Add Widget** 中创建小组件时，请确认 **Hostname Management** 已加入站点域名：

- **生产域名**：`blog.example.com`
- **本地开发域名（可选）**：`localhost`

获取 **Site Key** 与 **Secret Key** 后，前往管理后台填写并开启：

- **后台配置入口**：`https://blog.example.com/admin/settings`

## 其他插件如何扩展或集成

### 1. 在 `rin.plugin.json` 中声明 `requiresServices`

因为 `plugin-turnstile` 本身没有路由，消费它的插件必须在清单中声明 `requiresServices: ["turnstile"]`，确保 AOT 分发表在你的路由被请求时自动激活 `turnstile`：

```json
{
  "serverCapabilities": {
    "routes": ["/v1/feedback"],
    "requiresServices": ["turnstile"]
  }
}
```

### 2. 服务端可选注入并执行校验

```ts
import { Router } from "@openrin/contracts/router";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { TurnstileService } from "@openrin/plugin-turnstile/server";
import type { ServerEnv } from "@openrin/server";

export default defineServerPlugin({
  id: "feedback",
  inject: { required: ["router"], optional: ["turnstile"] },
  apply(ctx) {
    const router = ctx.require("router");
    const app = new Router<ServerEnv>();

    app.post("/", async (c) => {
      const body = (await c.req.json()) as { message: string; turnstileToken?: string };
      const user = c.get("user");
      const turnstile = ctx.service("turnstile") as TurnstileService | undefined;

      if (turnstile) {
        await turnstile.verify(
          c.get("db"),
          body.turnstileToken,
          c.req.header("CF-Connecting-IP") ?? undefined,
          user?.role === "admin",
        );
      }

      return c.json({ ok: true });
    });

    ctx.onDispose(router.route("/v1/feedback", app));
  },
});
```

### 3. 前端客户端岛屿渲染 Turnstile 小组件

从 SSR 站点上下文获取 `site.turnstileSiteKey`，在岛屿脚本中直接使用 `@openrin/ui/dom` 提供的 `createTurnstileWidget`：

```ts
import { createTurnstileWidget } from "@openrin/ui/dom";

let turnstileToken = "";
if (props.turnstileSiteKey) {
  const widget = createTurnstileWidget(props.turnstileSiteKey, (token) => {
    turnstileToken = token;
  });
  formEl.append(widget.element);
  // 提交失败时调用 widget.reset()，卸载时调用 widget.destroy()
}
```

## 源码目录结构

```text
packages/plugin-turnstile/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts                      # 注册 turnstile 服务与 admin:settings-sections
    ├── verify.ts                      # verifyTurnstileIfEnabled & verifyTurnstileWithConfig
    ├── admin.ts                       # 注册 settings:sections 插槽与模块文案
    └── TurnstileSettingsSection.vue   # 后台设置页 Turnstile 配置卡片
```

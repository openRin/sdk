# Cloudflare Turnstile

`@openrin/plugin-turnstile` (plugin ID: `turnstile`) provides Cloudflare Turnstile server-side Siteverify validation as a micro-kernel DI service (`turnstile`) along with an Admin Settings UI section for any public form or submission plugin.

## Purpose & When to Enable

- **When to enable**: Enable when your application exposes public/anonymous forms (comments, friend-link applications, contact forms, etc.) that need bot protection.
- **Lock status**: Optional (`"locked": false`, `"defaultEnabled": true`). When disabled or missing Site Key / Secret Key, verification passes through cleanly.

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `turnstile` |
| **Package** | `@openrin/plugin-turnstile` |
| **Entrypoints** | `server`: `./src/server.ts`, `admin`: `./src/admin.ts` |
| **Routes (`serverCapabilities.routes`)** | `[]` (no standalone HTTP routes) |
| **Events (`serverCapabilities.events`)** | `admin:settings-sections` |
| **Services Provided (`providesServices`)** | `["turnstile"]` |

### DI Service Provided: `TurnstileService`

Augments `@openrin/plugin-kernel`'s `Services["turnstile"]`:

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

- `verify(...)`: reads `turnstile.public` and `turnstile.secret` from `site_settings`, short-circuiting when `bypassForAdmin === true` or Turnstile is not fully configured.
- `verifyWithConfig(...)`: accepts pre-fetched settings (ideal when piggybacking on an existing `db.batch`), verifies against `https://challenges.cloudflare.com/turnstile/v0/siteverify`, and throws localized HTTP `400` `AppError`s (`turnstile.required`, `turnstile.unavailable`, `turnstile.failed`).

### Settings Section (`admin:settings-sections`)

- **Section ID**: `turnstile`
- **Storage Keys**:
  - `SETTING_KEYS.TURNSTILE_PUBLIC` (`turnstile.public`, `isPublic: true`): `{ enabled: boolean, siteKey: string }`, automatically projected to `PublicSiteConfig.turnstileSiteKey`;
  - `SETTING_KEYS.TURNSTILE_SECRET` (`turnstile.secret`, `isPublic: false`): secret key string (preserved when left blank; Admin reads `hasSecretKey: boolean`).

## Database Tables & Migrations

None. Stored inside the kernel `site_settings` table.

## Admin UI, Settings & Slots

- **Settings Slot**: Registers `TurnstileSettingsSection.vue` into `settings:sections` (ID: `turnstile-settings`, `order: 50`) for toggling Turnstile and saving Site Key / Secret Key.
- **Scoped Messages**: Registers `adminModules.mod_turnstile` (`en`, `zh-CN`, `zh-TW`, `ja`).

### Cloudflare Turnstile Hostname Checklist & Admin Configuration

When creating a widget in the Cloudflare Dashboard (**Turnstile → Add Widget**), add your hostnames under **Hostname Management**:

- **Production hostname**: `blog.example.com`
- **Local development (optional)**: `localhost`

After copying the **Site Key** and **Secret Key**, enable and save them in Admin Settings:

- **Admin configuration URL**: `https://blog.example.com/admin/settings`

## Extending or Integrating

### 1. Declare `requiresServices` in `rin.plugin.json`

Because `plugin-turnstile` has no routes of its own, consuming plugins must declare `requiresServices: ["turnstile"]` so AOT dispatch activates it whenever your route runs:

```json
{
  "serverCapabilities": {
    "routes": ["/v1/feedback"],
    "requiresServices": ["turnstile"]
  }
}
```

### 2. Inject and Verify on the Server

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

### 3. Render the Widget in a Client Island

Pass `site.turnstileSiteKey` from SSR into your island props and mount with `createTurnstileWidget` from `@openrin/ui/dom`:

```ts
import { createTurnstileWidget } from "@openrin/ui/dom";

let turnstileToken = "";
if (props.turnstileSiteKey) {
  const widget = createTurnstileWidget(props.turnstileSiteKey, (token) => {
    turnstileToken = token;
  });
  formEl.append(widget.element);
  // Call widget.reset() after errors, widget.destroy() on teardown
}
```

## Source Layout

```text
packages/plugin-turnstile/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts                      # Registers turnstile service & admin:settings-sections
    ├── verify.ts                      # verifyTurnstileIfEnabled & verifyTurnstileWithConfig
    ├── admin.ts                       # Registers settings:sections slot & i18n labels
    └── TurnstileSettingsSection.vue   # Admin Settings Turnstile form card
```

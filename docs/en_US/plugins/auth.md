# Auth & Users

`@openrin/plugin-auth` (plugin ID: `auth`, locked enabled) provides edge session auth (Cookie/JWT), PAT tokens, a generic OAuth2 engine, extensible RBAC roles, and user administration.

> [!TIP]
> **Quick Routing**
> - Configure GitHub / Google / Microsoft / OIDC sign-in with zero code → go to standalone plugin [Generic OAuth2 / OIDC Login](/en/ecosystem/plugin-oauth-oidc)
> - Register a custom OAuth provider or login method in code → see "Register Custom Auth Methods or OAuth2/OIDC Providers" below
> - Protect plugin routes or register custom RBAC roles → see "Register Custom Roles & RBAC Permissions" below
> - Inspect all 5 REST API tables and DB schema → expand the reference section at the bottom


## Screenshots

![Users and roles management page with account status and role selector](/screenshots/plugin-auth-admin.webp)

## Manifest & Capabilities

| Field | Value |
| :--- | :--- |
| **Plugin ID** | `auth` |
| **Package** | `@openrin/plugin-auth` |
| **Lock Status** | `"locked": true`, `"defaultEnabled": true` |
| **Entrypoints** | `server`: `./src/server.ts`, `admin`: `./src/admin.ts` |
| **Routes (`serverCapabilities.routes`)** | `/v1/auth`, `/v1/auth/oauth`, `/v1/tokens`, `/v1/users`, `/v1/setup` |
| **Injected Services** | Required: `router`, `auth`; Optional: `cron` (registers `auth:prune-sessions`) |
| **Events Emitted** | `auth:after-login`, `user:after-create`, `user:after-role-change`, `user:before-delete` (`bail` hook) |
| **Owned Tables** | `users`, `oauth_accounts`, `sessions`, `api_tokens` |

## Extending or Integrating

### 1. Register Custom Auth Methods or OAuth2/OIDC Providers

> [!NOTE]
> For mainstream OAuth2/OIDC providers (GitHub, Google, Microsoft, Discord, GitLab, Authentik, Keycloak, etc.), install the standalone [Generic OAuth2 / OIDC Login](/en/ecosystem/plugin-oauth-oidc) plugin and configure it in Admin Settings. The example below is for **code-level custom extensions**.

Inject the `auth` service and register an OAuth provider with `auth.registerOAuthProvider(...)` (automatically wired into `/v1/auth/oauth/:provider`, `/v1/auth/oauth/providers`, and `/v1/auth/methods`) or a non-OAuth method (Passkey, Magic Link, etc.) with `auth.registerMethod(...)`:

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

Declare `"services": ["auth"]` in your plugin's `rin.plugin.json` so AOT dispatch activates it on `/v1/auth/*` with zero overhead on public routes. For custom non-OAuth routes, reuse `issueUserSession`, `resolveOrCreateExternalAccount`, and `unlinkExternalAccount` from `@openrin/server/auth`.

### 2. Register Custom Roles & RBAC Permissions

Use `auth.registerRole(...)` (supporting `inherits` and localized `i18n` labels) and `auth.registerRolePermissions(...)` alongside `requirePermission`:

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
        description: "Can moderate community submissions",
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

Declare `"services": ["roles"]` in `rin.plugin.json` so AOT dispatch always activates your role registrations before any `requirePermission` check in cold isolates.

### 3. Block User Deletion via `user:before-delete`

Before executing `DELETE FROM users`, `plugin-auth` calls `kernel.events.bail("user:before-delete", { userId, db })`. Returning `{ blocked: true, messageKey }` aborts deletion with HTTP `409`:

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

Add `"user:before-delete"` to `serverCapabilities.events` in your plugin's `rin.plugin.json`.

## Admin UI, Routes & Slots

| Kind | ID / Name | Path / Slot | Access / Order | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| Root route (unwrapped) | `login` | `/login` | Public | Password login page (auto-discovers enabled auth methods and `login:methods` slot) |
| Root route (unwrapped) | `setup` | `/setup` | Public | First-run admin setup wizard (ASCII login username + optional Unicode display name) |
| Route & Nav | `users` | `/users` | `adminOnly: true`, `system` / `15` | User list, creation, role/status management, and deletion |
| Route & Nav | `tokens` | `/tokens` | Authenticated, `system` / `20` | PAT creation, listing, and batch revocation |
| Route | `profile` | `/profile` | Authenticated | Standalone profile & account security page (view-first progressive disclosure, hosting `profile:sections`) |
| Slot | `auth-user-footer` | `sidebar:footer` | `order: 10` | Sidebar user footer navigating to `/profile` with logout menu |

## Reference: REST API, Schema & Source Layout

<details>
<summary>Expand all 5 server REST API tables (<code>/v1/auth</code>, <code>oauth</code>, <code>tokens</code>, <code>users</code>, <code>setup</code>)</summary>

#### 1. Authentication, Methods, Roles & Identities (`/v1/auth`)

| Method & Path | Guard / Rate Limit | Description |
| :--- | :--- | :--- |
| `POST /v1/auth/login` | `rateLimit` 60/60s (`auth:login`) | Authenticates username/password (`mode: "cookie"` issues 14-day HttpOnly `rin_session` + non-HttpOnly `rin_logged_in=1`; `mode: "token"` issues 15-min JWT + 14-day refresh token), upgrades legacy password hashes, and emits `auth:after-login` |
| `POST /v1/auth/refresh` | `rateLimit` 60/60s (`auth:refresh`) | Rotates `refreshToken` and issues a fresh access token |
| `POST /v1/auth/logout` | Public | Revokes active session, invalidates isolate auth cache, and clears `rin_session` and `rin_logged_in` |
| `GET /v1/auth/me` | `requireAuth` | Returns `{ user, authMode, permissions }` |
| `PATCH /v1/auth/profile` | `requireAuth` | Updates display name, email, avatar (`/...` relative path or `http(s)://`), and password; bumps `cacheEpoch` when display name or avatar changes |
| `GET /v1/auth/methods` | Public | Evaluates all registered `AuthMethodDefinition` entries and returns `{ passwordEnabled: true, methods }` sorted by `order` |
| `GET /v1/auth/roles` | `requireAuth` | Returns `{ items }` listing all built-in and plugin-registered roles with permissions |
| `GET /v1/auth/identities` | `requireAuth` | Returns `{ hasPassword, items }` listing external `oauth_accounts` linked to the user |
| `DELETE /v1/auth/identities/:provider` | `requireAuth` | Unlinks an external identity; blocks lockout (`400`) when no password is set and it is the last identity |

#### 2. Generic OAuth2 Engine (`/v1/auth/oauth`)

Any plugin registering via `auth.registerOAuthProvider(...)` automatically reuses these routes:

| Method & Path | Guard | Description |
| :--- | :--- | :--- |
| `GET /v1/auth/oauth/providers` | Public | Returns `{ providers: [{ id, name }] }` for all enabled OAuth providers |
| `GET /v1/auth/oauth/:provider` | Public (`requireAuth` when `?intent=link`) | Sets anti-CSRF `state` cookies (`rin_oauth_state` / `rin_oauth_redirect` / `rin_oauth_intent`) and redirects to provider |
| `GET /v1/auth/oauth/:provider/callback` | Public (`requireAuth` when linking) | Validates state, calls `provider.exchangeCodeForProfile`, signs in / links account (`409` on conflict), issues session cookie, emits `auth:after-login`, and redirects safely |

#### 3. Personal Access Tokens (`/v1/tokens`)

All endpoints enforce `requireAuth` and `cacheScopeMiddleware("none")`:

| Method & Path | Description |
| :--- | :--- |
| `GET /v1/tokens` | Lists the current user's PAT metadata (hashes/secrets never returned) |
| `POST /v1/tokens` | Creates a `rin_pat_` token (case-insensitive per-user name uniqueness) and returns the plaintext token once |
| `POST /v1/tokens/batch` | Batch-revokes tokens (admins may revoke any; others only their own) |
| `DELETE /v1/tokens/:id` | Revokes a single token and clears the isolate auth cache |

#### 4. User Management (`/v1/users`)

All endpoints enforce `requirePermission("users:manage")`:

| Method & Path | Description |
| :--- | :--- |
| `GET /v1/users` | Lists all users ordered by `id ASC` |
| `POST /v1/users` | Creates a user with any registered role (`400` if unregistered; `409 users.usernameExists` on duplicate) |
| `PATCH /v1/users/:id` | Updates profile, role, status, or password; blocks downgrading/disabling the last active admin (`users.cannotDowngradeLastAdmin`) |
| `DELETE /v1/users/:id` | Deletes a user; prevents self-deletion and deleting the last active admin, and invokes `user:before-delete` bail hook first |

#### 5. Initial Setup (`/v1/setup`)

| Method & Path | Description |
| :--- | :--- |
| `GET /v1/setup/status` | Returns `{ initialized, embeddedAdminEnabled }` (controlled by `RIN_DISABLE_EMBEDDED_ADMIN`) |
| `POST /v1/setup` | First-run bootstrap: runs pending D1 migrations, creates initial `admin`, seeds `site_settings` and signing secret, and issues a session (`409 setup.alreadyInitialized` afterwards) |

</details>

<details>
<summary>Expand database schema (<code>0000_kernel.sql</code>)</summary>

Tables are created by `@openrin/db`'s kernel migration (`0000_kernel.sql`) and declared in `ownedTables` on `authServerPlugin`:

- **`users`**: `id`, `username` (unique), `display_name`, `email`, `avatar_url`, `password_hash`, `role` (`admin` / `author` / `member` or custom role ID), `status` (`active` / `disabled`), `created_at`, `updated_at`
- **`oauth_accounts`**: `id`, `user_id` (`ON DELETE CASCADE`), `provider`, `provider_user_id` (unique per provider), `access_token_enc`, `created_at`
- **`sessions`**: `id` (UUID), `user_id`, `token_hash` (SHA-256 unique), `refresh_token_hash`, `mode`, `user_agent`, `ip_address`, `expires_at`, `revoked_at`, `created_at`
- **`api_tokens`**: `id`, `user_id`, `name`, `token_hash` (SHA-256 unique), `prefix`, `scopes_json`, `last_used_at`, `expires_at`, `created_at`

</details>

<details>
<summary>Expand source layout</summary>

```text
packages/plugin-auth/
├── package.json
├── rin.plugin.json
└── src/
    ├── server.ts                  # Server entrypoint: lazy routes + Cron pruning
    ├── admin.ts                   # Admin entrypoint: login/setup/users/tokens + footer slot
    ├── server/
    │   ├── auth.ts                # /v1/auth routes (login / refresh / logout / me / profile)
    │   ├── auth-methods.ts        # /v1/auth/{methods,identities,roles} routes
    │   ├── auth-session.ts        # Delegates session issuance to @openrin/server/auth
    │   ├── oauth.ts               # Generic OAuth2 engine (/v1/auth/oauth/*)
    │   ├── setup.ts               # /v1/setup status & first-run bootstrap
    │   ├── tokens.ts              # /v1/tokens PAT CRUD + batch revoke
    │   └── users.ts               # /v1/users CRUD + dynamic role check + user:before-delete hook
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

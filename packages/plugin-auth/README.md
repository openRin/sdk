# `@openrin/plugin-auth`

Session authentication (Cookie & JWT + rotating refresh tokens), Personal Access Tokens (`rin_pat_*`), user management, first-run setup wizard, and scheduled session pruning for OpenRin applications (locked plugin).

## Exports

- `@openrin/plugin-auth/server` — Server plugin mounting `/v1/auth`, `/v1/tokens`, `/v1/users`, `/v1/setup` and the `auth:prune-sessions` cron job
- `@openrin/plugin-auth/admin` — Admin plugin registering `/login`, `/setup`, `/users`, `/tokens`, and the `sidebar:footer` user profile widget
- `@openrin/plugin-auth/rin.plugin.json` — Plugin manifest (`id: "auth"`, `locked: true`)

## Documentation

- English: [Auth & Users](../../docs/en_US/plugins/auth.md)
- 简体中文：[认证与用户权限](../../docs/zh_CN/plugins/auth.md)

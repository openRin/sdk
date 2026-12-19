# 通用 OAuth2 / OIDC 登录

`oauth-oidc`（包名 `@openrin/plugin-oauth-oidc`）是 OpenRin SDK 内置的通用 OAuth2 与 OpenID Connect（OIDC）登录插件（已取代原 `oauth-github` 插件），用于在单一管理入口下接入 GitHub、Google、Microsoft、Discord、GitLab、Authentik、Keycloak、Authelia、Okta、Casdoor 及任意自定义 OAuth2 / OIDC 身份提供商。

启用并配置后，所有提供商会自动出现在 **管理后台登录页** 与 **个人资料 → 关联账号** 页面中，无需任何数据库迁移。若站点此前已通过旧版 `oauth-github` 配置过 `oauth.github`，插件会在运行时与设置页自动无缝迁移并保留原有 `clientSecret`。

## 功能特性

- **多提供商动态注册**：通过 `auth.registerOAuthProviderResolver` 动态挂载任意数量的 OAuth2 / OIDC 提供商。
- **一键内置预设**：开箱即用支持 **GitHub**、**Google**、**Microsoft**、**Discord**、**GitLab**、**OIDC 自动发现** 与 **自定义 OAuth2**。
- **OIDC 自动发现与一键检测**：填写 `Issuer URL` 后点击 **自动发现并检测** 即可通过 HTTPS 拉取 `/.well-known/openid-configuration` 并自动填充端点（支持最多 3 跳安全 HTTPS 重定向、逐跳 SSRF 校验、128 KiB 响应上限与有界 TTL 缓存：最多 32 条、10 分钟有效期），并即时展示检测结果与错误信息。
- **PKCE S256 与灵活鉴权**：默认开启 PKCE（`S256`），支持 `client_secret_post` 与 `client_secret_basic` 两种 Token 端点鉴权方式。
- **Userinfo 与 ID Token 双回退**：优先请求 `userinfo_endpoint`，在 OIDC 省略 `userinfoUrl` 时可自动解码经由 TLS Token 端点返回的 JWT `id_token` 载荷；支持点路径 Claim 映射与 Discord CDN 头像 URL 自动拼接。
- **密钥零泄露**：配置存储在 `site_settings`（键 `oauth.oidc.providers`，`is_public = 0`），管理后台仅返回 `hasClientSecret` 标记，编辑其他字段时自动保留原有 `clientSecret`。

## 启用与旧版迁移

`@openrin/plugin-oauth-oidc` 已随 OpenRin SDK 内置并在默认配置下启用。部署后直接进入 **管理后台 → 站点设置 → 安全与登录 → 通用 OAuth2 / OIDC 登录** 即可管理所有提供商。

- **旧版 `oauth-github` 自动迁移**：若 D1 `site_settings` 中仍存在旧键 `oauth.github` 且尚未写入新键 `oauth.oidc.providers`，系统会自动将其映射为 `github` 预设并保留原有 `clientSecret`；首次保存设置后即写入 `oauth.oidc.providers` 并停止回退，删除后不会重新出现。
- **外部重复包兼容**：若部署变量 `RIN_PLUGINS` 中仍残留旧版 `openRin/plugin-oauth-oidc` 引用，CLI 会自动输出警告并跳过外部重复项，不会中断构建。

## 回调地址格式

每个提供商的回调地址（Redirect URI）按其 Slug 标识自动生成：

```text
https://<你的域名>/api/v1/auth/oauth/<provider-id>/callback
```

例如：

- Google（标识 `google`）：`https://blog.example.com/api/v1/auth/oauth/google/callback`
- Authentik（标识 `authentik`）：`https://blog.example.com/api/v1/auth/oauth/authentik/callback`

在添加或编辑提供商的弹窗中，界面会实时展示完整回调地址并提供一键复制按钮。

## 预设与配置指南

### GitHub

1. 打开 GitHub → **Settings → Developer settings → OAuth Apps → New OAuth App**。
2. 将 **Authorization callback URL** 设为 `https://<你的域名>/api/v1/auth/oauth/github/callback`。
3. 在插件设置中选择 **GitHub** 预设，填入 **Client ID** 与 **Client Secret** 并保存。

### Google

1. 打开 Google Cloud Console → **APIs & Services → Credentials → Create OAuth client ID**（应用类型选择 **Web application**）。
2. 在 **Authorized redirect URIs** 中添加 `https://<你的域名>/api/v1/auth/oauth/google/callback`。
3. 在插件设置中选择 **Google** 预设，填入 **Client ID** 与 **Client Secret** 并保存。

### Microsoft

1. 打开 Microsoft Entra 管理中心 → **App registrations → New registration**。
2. 将 Redirect URI（Web）设为 `https://<你的域名>/api/v1/auth/oauth/microsoft/callback`。
3. 在 **Certificates & secrets** 中生成客户端密钥，并在插件设置中选择 **Microsoft** 预设填入凭据。

### Discord

1. 打开 Discord Developer Portal → 创建应用 → **OAuth2**。
2. 添加 Redirect `https://<你的域名>/api/v1/auth/oauth/discord/callback`。
3. 在插件设置中选择 **Discord** 预设并填入 **Client ID** 与 **Client Secret**。插件已内置 Discord 的 `identify email` 作用域及 CDN 头像地址自动推导。

### GitLab

1. 在 GitLab（`gitlab.com` 或自建实例）中进入 **User Settings / Admin → Applications**。
2. 添加回调地址 `https://<你的域名>/api/v1/auth/oauth/gitlab/callback`，勾选 `openid`、`email`、`profile`。
3. 在插件设置中选择 **GitLab** 预设；如使用自建 GitLab，展开 **高级设置（一般无需修改）** 填入自建实例的 `Issuer URL` 与端点地址即可。

### OIDC 自动发现（Authentik / Keycloak / Authelia / Okta）

1. 选择 **OIDC 自动发现** 预设，设置易辨识的 Slug（如 `authentik` 或 `keycloak`）。
2. 填入 **Issuer URL**（例如 `https://auth.example.com/application/o/rin`），点击 **自动发现并检测**；成功时会自动填充 Authorization / Token / Userinfo 端点并在支持时自动开启 PKCE，失败时直接显示具体诊断原因。
3. 填入 **Client ID** 与 **Client Secret**（公开 PKCE 客户端可留空 Secret，并保持开启 **PKCE S256**）。

### 自定义 OAuth2

选择 **自定义 OAuth2** 预设后，高级设置区域会自动展开（其中的「用户信息字段映射」默认折叠，标准 OIDC/OAuth2 提供商无需填写），可按需配置：

- **Authorization URL**、**Token URL**、**Userinfo URL**（均为必填/可选的公网 `https://` 地址）
- **权限范围（Scopes）** 与 **Token 鉴权方式**（`client_secret_post` 或 `client_secret_basic`）
- **Claim 字段映射**：支持点路径语法（例如 `data.user.id`、`profile.email`），未填写时自动回退到标准 OIDC/OAuth2 字段（`sub` / `id`、`preferred_username` / `username`、`name`、`email`、`picture` / `avatar_url`）。

## 安全最佳实践

- **保持开启 PKCE（S256）**：除明确不兼容 PKCE 的旧版 OAuth2 服务外，建议始终启用 PKCE（`S256`）以防止授权码拦截攻击。
- **谨慎开启自动注册**：`允许新用户注册` 默认关闭，仅允许已绑定账号或通过个人资料手动关联登录；如需开放注册，请将默认角色保持在最小权限（`member`）。
- **强制 HTTPS 与公网端点**：插件在保存与 OIDC 自动发现阶段均会拒绝非 `https://` 地址以及回环/内网/云元数据地址（如 `localhost`、`127.0.0.1`、`169.254.169.254`、私有网段与 IPv6 内网段），防止 SSRF。
- **密钥保护**：客户端密钥仅保存在服务端非公开配置中，不会下发给浏览器；留空保存即可安全保留现有密钥。

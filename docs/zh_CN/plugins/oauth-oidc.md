# 通用 OAuth2 / OIDC 登录

`@openrin/plugin-oauth-oidc` 在管理后台提供开箱即用的多提供商 OAuth2 / OIDC 登录配置（已取代旧版 `oauth-github`），无需数据库迁移或编写胶水代码。


## 界面预览

![通用 OAuth2 / OIDC 登录设置页与预设提供商列表](/screenshots/plugin-oauth-admin.webp)

## 清单与能力

| 字段 | 值 |
| :--- | :--- |
| **Plugin ID** | `oauth-oidc` |
| **Package** | `@openrin/plugin-oauth-oidc` |
| **锁定状态** | 可选（`"defaultEnabled": true`） |
| **目标入口** | `server`: `./src/server.ts`，`admin`: `./src/admin.ts` |
| **依赖服务** | `auth`、`router`（动态通过 `auth.registerOAuthProviderResolver` 挂载提供商） |
| **路由 / 事件** | `/v1/admin/oauth-oidc`、`admin:settings-sections` |
| **存储键** | `site_settings` 中的 `oauth.oidc.providers`（`is_public = 0`，自动保留 `clientSecret`） |
| **定位区别** | 本插件面向**后台可视化配置**；如需在代码中注册自定义非 OAuth 登录或定制协议逻辑，请参阅 [认证与用户权限](./auth.md) |

## 核心特性

- **一键内置预设**：支持 GitHub、Google、Microsoft、Discord、GitLab、OIDC 自动发现与自定义 OAuth2。
- **OIDC 自动发现与检测**：输入 `Issuer URL` 点击 **自动发现并检测** 即可拉取 `/.well-known/openid-configuration`（最多 3 跳 HTTPS 重定向、逐跳 SSRF 校验、128 KiB 上限、最多 32 条 / 10 分钟 TTL 缓存）。
- **PKCE S256 与双回退解析**：默认开启 PKCE（`S256`），支持 `client_secret_post` / `client_secret_basic`；优先请求 `userinfo_endpoint`，缺失时自动解码经 TLS Token 端点返回的 JWT `id_token` 载荷，并支持点路径 Claim 映射与 Discord 头像拼接。
- **旧版自动迁移**：若 D1 仍存在旧键 `oauth.github` 且未写入 `oauth.oidc.providers`，自动映射为 `github` 预设并保留 `clientSecret`；首次保存后停止回退。若 `RIN_PLUGINS` 残留旧外部包引用，CLI 会输出警告并自动跳过重复项。

## 回调地址速查表

进入 **管理后台 → 站点设置 → 安全与登录 → 通用 OAuth2 / OIDC 登录** 即可管理所有提供商。回调地址统一格式为 `https://<你的域名>/api/v1/auth/oauth/<provider-id>/callback`（弹窗内提供实时复制按钮）：

| 提供商 / 预设 | 推荐 Slug | 回调地址（Redirect URI） | 默认关键参数 / 说明 |
| :--- | :--- | :--- | :--- |
| **GitHub** | `github` | `https://<你的域名>/api/v1/auth/oauth/github/callback` | 填入 Client ID / Secret 即可 |
| **Google** | `google` | `https://<你的域名>/api/v1/auth/oauth/google/callback` | 应用类型选择 Web application |
| **Microsoft** | `microsoft` | `https://<你的域名>/api/v1/auth/oauth/microsoft/callback` | Entra App registrations（Web） |
| **Discord** | `discord` | `https://<你的域名>/api/v1/auth/oauth/discord/callback` | 内置 `identify email` 与 CDN 头像拼接 |
| **GitLab** | `gitlab` | `https://<你的域名>/api/v1/auth/oauth/gitlab/callback` | 勾选 `openid` / `email` / `profile`；自建可扩展高级端点 |
| **OIDC 自动发现** | 例：`authentik` | `https://<你的域名>/api/v1/auth/oauth/authentik/callback` | 适用于 Authentik / Keycloak / Authelia / Okta |
| **自定义 OAuth2** | 自定义 slug | `https://<你的域名>/api/v1/auth/oauth/<slug>/callback` | 支持手动端点、鉴权方式与点路径 Claim 映射 |

<details>
<summary>展开 7 类提供商控制台详细配置步骤</summary>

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
3. 在插件设置中选择 **Discord** 预设并填入 **Client ID** 与 **Client Secret**。

### GitLab

1. 在 GitLab（`gitlab.com` 或自建实例）中进入 **User Settings / Admin → Applications**。
2. 添加回调地址 `https://<你的域名>/api/v1/auth/oauth/gitlab/callback`，勾选 `openid`、`email`、`profile`。
3. 选择 **GitLab** 预设；如使用自建 GitLab，展开 **高级设置（一般无需修改）** 填入自建实例的 `Issuer URL` 与端点地址。

### OIDC 自动发现（Authentik / Keycloak / Authelia / Okta）

1. 选择 **OIDC 自动发现** 预设，设置易辨识的 Slug（如 `authentik` 或 `keycloak`）。
2. 填入 **Issuer URL**（例如 `https://auth.example.com/application/o/rin`），点击 **自动发现并检测**；成功时自动填充 Authorization / Token / Userinfo 端点并在支持时开启 PKCE，失败时直接显示诊断原因。
3. 填入 **Client ID** 与 **Client Secret**（公开 PKCE 客户端可留空 Secret，并保持开启 **PKCE S256**）。

### 自定义 OAuth2

选择 **自定义 OAuth2** 预设后，高级设置区域自动展开（「用户信息字段映射」默认折叠，标准 OIDC/OAuth2 提供商无需填写）：

- **Authorization URL**、**Token URL**、**Userinfo URL**（公网 `https://` 地址）
- **权限范围（Scopes）** 与 **Token 鉴权方式**（`client_secret_post` 或 `client_secret_basic`）
- **Claim 字段映射**：支持点路径语法（例如 `data.user.id`、`profile.email`），未填写时自动回退到标准字段（`sub` / `id`、`preferred_username` / `username`、`name`、`email`、`picture` / `avatar_url`）。

</details>

## 安全最佳实践

- **保持开启 PKCE（S256）**：除明确不兼容 PKCE 的旧版 OAuth2 服务外，建议始终启用以防止授权码拦截攻击。
- **谨慎开启自动注册**：`允许新用户注册` 默认关闭；如需开放注册，请将默认角色保持在最小权限（`member`）。
- **强制 HTTPS 与公网端点**：保存与 OIDC 自动发现均会拒绝非 `https://` 地址及回环/内网/云元数据地址（如 `localhost`、`127.0.0.1`、`169.254.169.254`、私有网段与 IPv6 内网段），防止 SSRF。
- **密钥保护**：后台仅返回 `hasClientSecret` 标记，留空保存即可安全保留现有密钥。

# AGENTS.md — OpenRin SDK (`@openrin/*`)

App-agnostic edge application SDK for Cloudflare Workers + D1: 23 lockstep-versioned `@openrin/*` packages with zero app- or blog-specific business logic.

## Commands

`bun run`: `build` (`sdk:build`), `check` (`turbo check && openrin check-i18n --sdk`), `lint`, `lint:fix`, `test`, `sdk:verify`, `sdk:pack`, `sdk:version <ver>`, `sdk:publish`.

## Acyclic Package DAG (23 `@openrin/*` packages, strictly downward)

1. **Foundations**: `contracts`, `jsx`, `db`, `plugin-kernel`, `i18n`, `markdown`, `ui` (Vue 3 + `./ssr` + `./dom`).
2. **Edge Shell**: `edge-core` — zero-business-logic Cloudflare kernel (`drivers`, `static`, `live`, `resources`, `worker`); depends only on `contracts` and `plugin-kernel`.
3. **App Runtime & UI Kits**: `core`, `theme-sdk`, `server`, `admin-runtime`, `admin-ui`.
4. **Hosts**: `web-host`, `admin-app` — dynamic runtime shells consumed by `@openrin/cli` codegen.
5. **Platform Plugins (7)**: `plugin-admin-console`, `plugin-auth`, `plugin-renderer-jsx`, `plugin-themes`, `plugin-notifications`, `plugin-modules`, `plugin-mcp` (`manifestVersion: 2`). Optional third-party integrations `plugin-oauth-oidc` and `plugin-turnstile` live in standalone repos.
6. **Tooling**: `cli` (`openrin sync|build|dev|start|deploy|check-i18n|check-styles|check-guards`). `openrin start` lazy-loads CLI subcommands and provides the Bun self-hosted runtime (`SqliteD1Adapter`, `LocalR2Bucket`, `LocalTaskQueue`, `LocalAssetsFetcher`, `CronScheduler`) with zero extra runtime dependencies.

> **Hard boundary**: Never add blog/CMS domain logic (entries, comments, moments, friends, tags) into `@openrin/*`. Domain code lives in `openRin/Rin` or external plugins.

## Branching & Release Train

- **2 primary npm channels** (`release` [`latest` + `release`] and `nightly`) + **`rc`/`alpha` backward-compatible aliases**: `scripts/lib/dist-tags.ts` enforces monotonic forward-only cascading dist-tags (`release <= rc <= alpha <= nightly`). Publishing a stable release automatically fast-forwards `rc`, `alpha`, and any older `nightly` without ever downgrading a newer tag.
- **`main` (`dev`) is source-only**: pushes to `main` NEVER publish to npm (`*-dev*` tags are rejected). Daily `0 1 * * *` cron publishes `nightly` only when non-doc files changed since the last `v*-nightly.*` tag, and dispatches `sdk-published` to `openRin/Rin` strictly for `nightly`.
- **Direct-from-`main` releases**: use `.github/workflows/release.yml` (`workflow_dispatch` on `main`, input `version=X.Y.Z`) to bump, verify, tag `vX.Y.Z` (triggering `publish.yml`), and advance `main` to `X.Y.(Z+1)-dev`. Fix issues by shipping patch releases (`X.Y.(Z+1)`).
- **`openRin/Rin` CI auto-links `openRin/sdk@main` (no npm publish needed for PR/`main` verification)**: All `openRin/Rin` `main`/PR workflows (`ci.yml`, `benchmark.yml`, `stress-test.yml`, `stress-frontend.yml`, `deploy-demo.yml`, `deploy-next.yml`) automatically check out `openRin/sdk@main` and run `bun run scripts/link-local-sdk.ts .rin/sdk-src`. `openRin/Rin` PRs consuming new `openRin/sdk@main` contracts do **NOT** need a prior npm release — test locally via `bun run scripts/link-local-sdk.ts ../sdk`, restore `package.json`/`bun.lock` (never commit `file:`/`link:`/`overrides`), and push to PR CI directly. Only `publish-blog.yml` and `release/*` branches install pinned `@openrin/*` from npm via `--frozen-lockfile`.
- **Branch discipline**: Features and bugfixes land directly on `main` (which stays CI-green and verified on the live demo site).

## Issue & PR Fix Protocol

- Link issues in commit messages and PRs using `Fixes #N` / `Closes #N` / `Resolves #N` so GitHub closes them natively on PR merge and `notify-released-issues.yml` silently labels them on stable `vX.Y.Z` release tags.
- Include concrete verification evidence in PRs (`lint`, `check`, `test`, `sdk:verify`, plus reproduction proof).
- `notify-released-issues.yml` runs silently on stable `vX.Y.Z` release tags only, adding the `released` label and clearing `fixed-in-*` labels with zero bot comments and zero `PATCH` close calls (preventing email notification storms).

## Engineering Boundaries

- **Files & Types**: Target `<300` lines/file; no `.mjs` (`.ts`/`.js` only); `strict: true`, avoid `any`; validate inputs with `@openrin/contracts` (`v`/`validateJson`).
- **Vue 3 & UI**: `<script setup lang="ts">`, typed `defineProps`/`defineEmits`, `@openrin/ui` `Rin*` primitives (no raw flex/grid `<div>`s or native form inputs), `lucide-vue-next` (`:size="N"`), SSR `<Icon icon={...} />`, zero hand-written `<svg>`.
- **Badge & Status Indicator Rule**: Max 1 primary badge per row; omit redundant badges for default/normal states (exception-only). Use borderless `RinBadge variant="dot"` for list/table statuses, `variant="counter"` (hidden at `0`, cap `99+`) for counts, and plain muted text / `tabular-nums` / `<RinCode>` for versions, sizes, HTTP codes, token prefixes, KPI metrics, diff counts, and multi-value metadata lists. Never make `RinBadge` clickable.
- **Dynamic-Height List Layout Rule**: On pages containing dynamically growing elements (lists, tables, card feeds), do not stack large blocks above them and **never place other feature sections or guide cards below them (footers excluded)** so first-screen list height stays generous. Put guides/auxiliary info behind a top action-bar button + Popover/Dialog, or split them into separate tabs. Every list view (Admin and public) must support pagination (use `<AdminPagination>` from `@openrin/admin-ui` in Admin).
- **Styling & CSS Guard**: Pure `.less` + `var(--rin-*)` tokens (no Tailwind). Never bare-`@import` `@openrin/ui/styles/(index|tokens|prose|reset|primitives|controls|feedback).less` inside plugins/themes (enforced by `@openrin/cli` CSS guard; use `@import (reference)` only if Less-level reference is required). Left accent borders (`border-left*`/`border-inline-start*`, excluding `0`/`none` resets) and inset left-bar shadows (`box-shadow: inset <non-zero-x> 0 ...`) are disallowed by `openrin check-styles` (run in `bun run lint`); prose citations may opt out via `/* allow-left-border: <reason> */` only when left `border-radius` corners are zero. `openrin check-styles` also bans `outline` / `outline-offset` (`input-focus-outline`), hard `inset` focus rings (`input-focus-inset-ring`), and `ring-offset-*` / `outline-offset-*` / `ring-inset` utility classes (`input-focus-utility`) on `input` / `textarea` / `select` controls (use `outline: none` + `border-color` shift and optional soft outer `box-shadow: 0 0 0 3px var(--rin-focus-ring, ...)` glow; `@media (forced-colors: active)` and non-text input types are exempt; suppress with `/* allow-input-focus-outline: <reason> */`).
- **Static Guardrails (`openrin check-guards`)**: Enforced in `bun run lint`; blocks `waitUntil()`, Node-only/SQLite imports in Worker code, hardcoded `X-Rin-*` cache headers, island `innerHTML`/`outerHTML`/`insertAdjacentHTML`, `name="password"`, `sanitizeRenderedHtml(...svg...)`, empty `catch {}` blocks, dummy `{}` rate-limit env, in-memory rate-limit Maps/Sets/helpers (`no-in-memory-rate-limit`, non-suppressible), bare `@openrin/ui/styles/*.less` imports, Tailwind imports, and `.mjs` files. Suppressible rules require `// allow-guard:<rule>: <reason>`.
- **HTML vs. SVG Sanitization (Strict Separation)**:
  - **HTML** slots MUST use `sanitizeRenderedHtml` (`@openrin/markdown/edge`).
  - **SVG** slots (uploaded SVGs, inline icons, badges, custom theme/nav SVGs) **MUST** use **`sanitizeSvg`** (`@openrin/markdown/edge`) — **NEVER** pass SVG through `sanitizeRenderedHtml` and **NEVER** write ad-hoc regex SVG cleaners.
  - Inside SVG `<style>` blocks and inline `style` attributes, CSS backslash escapes (`\hex` / `\.`) MUST be decoded before filtering dangerous constructs (`url(`, `@import`, `expression(`, `javascript:`, `behavior`, `-moz-binding`).
- **Outbound Fetch / Webhook SSRF Guard**: Every server-side outbound `fetch()` to user-configured URLs (webhooks, feeds, OIDC discovery, remote imports) MUST validate hosts via `isBlockedRemoteHost` AND intercept redirects (`redirect: "manual"`, re-checking every `Location` hop with `isBlockedRemoteHost`), with `AbortSignal.timeout(...)` and streaming byte caps.
- **Auth & PAT Cache Invalidation**: Every in-memory auth cache (e.g. `mcpAuthCacheByDb`) MUST be synchronously invalidated whenever a PAT is revoked/deleted or a user is banned/disabled/role-changed/deleted.
- **Auth & OAuth Invariants**: Bind `providerId` into `rin_oauth_state` with constant-time `timingSafeEqual` (RFC 9700 mix-up protection); isolate dynamic OAuth resolvers with `Promise.allSettled`; isolate PKCE `codeVerifier` strictly to `provider.usePkce === true`; backfill `rin_logged_in=1` on authenticated `rin_session` cookie requests when absent.
- **Edge Runtime & Memory Safety**: Bound all in-memory caches/`Map`s (LRU + TTL); set `AbortSignal.timeout(...)` + streaming byte caps on external `fetch()`; keep `scrypt` Free-Tier-safe (`N=1024, r=8, p=1`); finalize native SQLite statements in `finally` and drain queues before closing SQLite on shutdown; never use `:where(.class)` when beating `reset.less` `(0,0,1)` element resets.
- **i18n**: Register lazy admin locale bundles with `addLocaleLoader`; every change must pass `openrin check-i18n --sdk` with **0 issues** (parity across `en`, `zh-CN`, `zh-TW`, `ja`, 0 unused/missing/duplicate keys, matching placeholders).
- **Docs Sync (Mandatory)**: Keep `docs/zh_CN/` and `docs/en_US/` updated in the same task whenever packages, CLI commands, workflows, or plugin capabilities change, preserving exact `# H1` titles. **All plugin docs must include screenshots**: every SDK platform plugin doc (`docs/{zh_CN,en_US}/plugins/*.md`) and official plugin MUST include real 2K screenshots (`2880x1800`, captured at `1440x900 @ 2x`), processed via `../docs/scripts/optimize-screenshots.ts` and referenced as `/screenshots/<name>.webp` in both `zh_CN` and `en_US`.
- **Commits**: Conventional (`feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `test:`).

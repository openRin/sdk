# AGENTS.md — OpenRin SDK (`@openrin/*`)

App-agnostic edge application SDK for Cloudflare Workers + D1: 25 lockstep-versioned `@openrin/*` packages with zero app- or blog-specific business logic.

## Commands

`bun run`: `build` (`sdk:build`), `check` (`turbo check && openrin check-i18n --sdk`), `lint`, `lint:fix`, `test`, `sdk:verify`, `sdk:pack`, `sdk:version <ver>`, `sdk:publish`.

## Acyclic Package DAG (25 `@openrin/*` packages, strictly downward)

1. **Foundations**: `contracts`, `jsx`, `db`, `plugin-kernel`, `i18n`, `markdown`, `ui` (Vue 3 + `./ssr` + `./dom`).
2. **Edge Shell**: `edge-core` — zero-business-logic Cloudflare kernel (`drivers`, `static`, `live`, `resources`, `worker`); depends only on `contracts` and `plugin-kernel`.
3. **App Runtime & UI Kits**: `core`, `theme-sdk`, `server`, `admin-runtime`, `admin-ui`.
4. **Hosts**: `web-host`, `admin-app` — dynamic runtime shells consumed by `@openrin/cli` codegen.
5. **Platform Plugins (9)**: `plugin-admin-console`, `plugin-auth`, `plugin-oauth-oidc`, `plugin-turnstile`, `plugin-renderer-jsx`, `plugin-themes`, `plugin-notifications`, `plugin-modules`, `plugin-mcp` (`manifestVersion: 2`).
6. **Tooling**: `cli` (`openrin sync|build|dev|start|deploy|check-i18n|check-styles`). `openrin start` lazy-loads CLI subcommands and provides the Bun self-hosted runtime (`SqliteD1Adapter`, `LocalR2Bucket`, `LocalTaskQueue`, `LocalAssetsFetcher`, `CronScheduler`) with zero extra runtime dependencies.

> **Hard boundary**: Never add blog/CMS domain logic (entries, comments, moments, friends, tags) into `@openrin/*`. Domain code lives in `openRin/Rin` or external plugins.

## Branching & Release Train

- **3 primary npm channels** (`release` [`latest` + `release`], `rc`, `nightly`) + **`alpha` backward-compatible alias**: `scripts/lib/dist-tags.ts` enforces monotonic forward-only cascading dist-tags (`release <= rc <= alpha <= nightly`). Publishing to a more stable channel automatically fast-forwards every older downstream tag without ever downgrading a newer one.
- **`main` (`dev`) is source-only**: pushes to `main` NEVER publish to npm (`*-dev*` tags are rejected). Daily `0 1 * * *` cron publishes `nightly` only when non-doc files changed since the last `v*-nightly.*` tag, and dispatches `sdk-published` to `openRin/Rin` strictly for `nightly` (never for `release/*` tags).
- **Short-lived release branches**: develop and soak features/fixes on `main` first; cut `release/<major>.<minor>` via `cut-release.yml` only 1–2 days before release directly at `v<X.Y.Z>-rc.1`. Use `promote-release.yml` (`rc` | `release` | `patch`) for RC updates, stable promotion, and post-release patch hotfixes (`X.Y.(Z+1)`). `release-readiness.yml` checks soak gates daily (≥1d soak, green CI, 0 `release-blocker` issues, 0 `fix:` in 48h for `release`).
- **Branch discipline**: Features land on `main` only. Bugfixes land on `main` first, then cherry-pick to active `release/*` branches only for RC blockers or post-release security/critical patches.

## Issue & PR Fix Protocol

- Link issues in commit messages and PRs using `Fixes #N` / `Closes #N` / `Resolves #N` so `notify-released-issues.yml` labels and notifies issues automatically on tag push.
- Include concrete verification evidence in PRs (`lint`, `check`, `test`, `sdk:verify`, plus reproduction proof).
- Issue notifications use concise `en_US` comments (`This fix has been published in \`<tag>\` (\`<channel>\` channel).`), deduplicated per tag; stable `release` tags auto-close open linked issues and clear `fixed-in-*` labels.

## Engineering Boundaries

- **Files & Types**: Target `<300` lines/file; no `.mjs` (`.ts`/`.js` only); `strict: true`, avoid `any`; validate inputs with `@openrin/contracts` (`v`/`validateJson`).
- **Vue 3 & UI**: `<script setup lang="ts">`, typed `defineProps`/`defineEmits`, `@openrin/ui` `Rin*` primitives (no raw flex/grid `<div>`s or native form inputs), `lucide-vue-next` (`:size="N"`), SSR `<Icon icon={...} />`, zero hand-written `<svg>`.
- **Dynamic-Height List Layout Rule**: On pages containing dynamically growing elements (lists, tables, card feeds), do not stack large blocks above them and **never place other feature sections or guide cards below them (footers excluded)** so first-screen list height stays generous. Put guides/auxiliary info behind a top action-bar button + Popover/Dialog, or split them into separate tabs. Every list view (Admin and public) must support pagination (use `<AdminPagination>` from `@openrin/admin-ui` in Admin).
- **Styling & CSS Guard**: Pure `.less` + `var(--rin-*)` tokens (no Tailwind). Never bare-`@import` `@openrin/ui/styles/(index|tokens|prose|reset|primitives|controls|feedback).less` inside plugins/themes (enforced by `@openrin/cli` CSS guard; use `@import (reference)` only if Less-level reference is required). Left accent borders (`border-left*`/`border-inline-start*`, excluding `0`/`none` resets) and inset left-bar shadows (`box-shadow: inset <non-zero-x> 0 ...`) are disallowed by `openrin check-styles` (run in `bun run lint`); prose citations may opt out via `/* allow-left-border: <reason> */` only when left `border-radius` corners are zero.
- **Cache & Edge Safety**: Set response cache scopes via `@openrin/server/cache-scope` helpers; **zero `waitUntil`** in production code (use Cloudflare Queue `TASK_QUEUE` with `max_batch_size: 1`); no Node-only APIs (`node:fs`/`node:child_process`) in Worker runtime bundles.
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

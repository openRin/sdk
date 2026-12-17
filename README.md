# OpenRin SDK (`@openrin/*`)

Shared, version-locked foundation packages for [Rin](https://github.com/openRin/Rin), [OpenRin Stats](https://github.com/openRin/stats), and community plugins/themes.

## Packages (9 Lockstep Packages)

| Package | Role |
| :--- | :--- |
| `@openrin/contracts` | Typed API contracts, micro-validator, and zero-dependency edge router |
| `@openrin/db` | Cloudflare D1 query helpers, SQL builders, plugin KV isolation, and migration runner |
| `@openrin/ui` | App-agnostic Vue 3 UI primitives, Less design tokens, and browser utilities |
| `@openrin/plugin-kernel` | Workers-native Cordis-style plugin micro-kernel (Fiber, DI, EventBus, Reconciler) |
| `@openrin/edge-core` | Zero-business-logic Cloudflare Workers runtime (`drivers`, `live`, `resources`) |
| `@openrin/i18n` | Lightweight i18n dictionaries, locale routing helpers, and typed translator |
| `@openrin/markdown` | Edge-safe and browser-extensible Markdown compiler, sanitizer, and highlighter |
| `@openrin/theme-sdk` | Synchronous Micro-JSX SSR runtime, layout primitives, and theme contracts |
| `@openrin/ssg` | Lightweight static site generator and docs preset |

All internal `@openrin/*` dependencies are published with **exact pinned versions** (no `^` range drift) so downstream apps can lock a single release version across all 9 packages.

## Development & Verification

```bash
bun install
bun run lint
bun run check
bun run test
bun run sdk:verify
```

## Releasing a Pinned Version

1. Configure `NPM_TOKEN` in repository/organization Secrets (or configure npm Trusted Publishing for `.github/workflows/publish.yml`).
2. Bump all 9 packages in lockstep, commit, and tag:

```bash
bun run sdk:version 1.0.1
git add -A && git commit -m "chore(release): v1.0.1"
git tag v1.0.1 && git push origin main --tags
```

Or run **Actions → Publish @openrin/* SDKs → Run workflow** (`dry_run: true/false`).

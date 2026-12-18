## Linked Issue

<!-- Use Fixes #123 / Closes #123 / Resolves #123 so the release notifier bot tracks this fix automatically. -->
Fixes #

## Target Branch

- [ ] `main` (default — features and all bugfixes land here first)
- [ ] `release/*` (cherry-picked bugfix only; never merge features into `release/*`)

## Summary

<!-- Concise summary of what changed and why. -->

## Verification Evidence

- [ ] `bun run lint`
- [ ] `bun run check` (including `openrin check-i18n --sdk`)
- [ ] `bun run test`
- [ ] `bun run sdk:verify`

<!-- Paste relevant test counts, command output, or reproduction confirmation below. -->

## Docs Sync Checklist

- [ ] Updated `docs/zh_CN/` and `docs/en_US/` (kept `# H1` titles identical) — or confirmed no docs impact
- [ ] Kept app/blog-specific business logic out of `@openrin/*`

# `@openrin/plugin-modules`

Admin module manager, schema-driven plugin configuration UI, orphaned data purge workflow, and GitHub App Manifest community plugin deployment (locked plugin).

## Exports

- `@openrin/plugin-modules/server` — Server plugin mounting `/v1/admin/plugins` GitHub App manifest, installation, repo sync, and workflow dispatch routes
- `@openrin/plugin-modules/admin` — Admin plugin registering `/modules` management and deployment UI
- `@openrin/plugin-modules/rin-plugin.json` — Plugin manifest (`id: "modules"`, `locked: true`)

## Documentation

- English: [Modules & Deploy](../../docs/en_US/plugins/modules.md)
- 简体中文：[模块与社区插件部署](../../docs/zh_CN/plugins/modules.md)

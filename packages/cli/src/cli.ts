import { deployCloudflareWorker } from "./cloudflare/deploy-cf.ts";
import { buildApp, syncAppPlugins } from "./commands/build.ts";
import { checkI18nCommand } from "./commands/check-i18n.ts";
import { checkStylesCommand } from "./commands/check-styles.ts";
import { devApp } from "./commands/dev.ts";
import { startApp } from "./commands/start.ts";

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const root = process.cwd();

  switch (command) {
    case "sync":
      await syncAppPlugins(root);
      break;
    case "build":
      await buildApp(root);
      break;
    case "dev":
      await devApp(root, { admin: rest.includes("--admin") });
      break;
    case "start":
      await startApp(root, rest);
      break;
    case "deploy":
      await deployCloudflareWorker(root);
      break;
    case "check-i18n": {
      const result = await checkI18nCommand(root, rest);
      if (!result.ok) process.exit(1);
      break;
    }
    case "check-styles": {
      const result = checkStylesCommand(root, rest);
      if (!result.ok) process.exit(1);
      break;
    }
    default:
      console.error(
        "Usage: openrin <sync|build|dev [--admin]|start [--port 3000] [--host 0.0.0.0] [--data-dir ./data] [--build]|deploy|check-i18n [--sdk] [--cwd <dir>]|check-styles [--cwd <dir>] [--json]>",
      );
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

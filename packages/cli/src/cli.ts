import { deployCloudflareWorker } from "./cloudflare/deploy-cf.ts";
import { buildApp, syncAppPlugins } from "./commands/build.ts";
import { devApp } from "./commands/dev.ts";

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
    case "deploy":
      await deployCloudflareWorker(root);
      break;
    default:
      console.error("Usage: openrin <sync|build|dev [--admin]|deploy>");
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

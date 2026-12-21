async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const root = process.cwd();

  switch (command) {
    case "sync": {
      const { syncAppPlugins } = await import("./commands/build.ts");
      await syncAppPlugins(root);
      break;
    }
    case "build": {
      const { buildApp } = await import("./commands/build.ts");
      await buildApp(root);
      break;
    }
    case "dev": {
      const { devApp } = await import("./commands/dev.ts");
      await devApp(root, { admin: rest.includes("--admin") });
      break;
    }
    case "start": {
      const { startApp } = await import("./commands/start.ts");
      await startApp(root, rest);
      break;
    }
    case "deploy": {
      const { deployCloudflareWorker } = await import("./cloudflare/deploy-cf.ts");
      await deployCloudflareWorker(root);
      break;
    }
    case "check-i18n": {
      const { checkI18nCommand } = await import("./commands/check-i18n.ts");
      const result = await checkI18nCommand(root, rest);
      if (!result.ok) process.exit(1);
      break;
    }
    case "check-styles": {
      const { checkStylesCommand } = await import("./commands/check-styles.ts");
      const result = checkStylesCommand(root, rest);
      if (!result.ok) process.exit(1);
      break;
    }
    case "check-guards": {
      const { checkGuardsCommand } = await import("./commands/check-guards.ts");
      const result = checkGuardsCommand(root, rest);
      if (!result.ok) process.exit(1);
      break;
    }
    default:
      console.error(
        "Usage: openrin <sync|build|dev [--admin]|start [--port 3000] [--host 0.0.0.0] [--data-dir ./data] [--build]|deploy|check-i18n [--sdk] [--cwd <dir>]|check-styles [--cwd <dir>] [--json]|check-guards [--cwd <dir>] [--json]>",
      );
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

/// <reference types="bun" />
import { writeFileSync } from "node:fs";
import type { ScenarioResult } from "./scenarios.ts";
import { DATASET_COUNTS } from "./seed.ts";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function buildMarkdownSummary(
  results: readonly ScenarioResult[],
  seedMs: number,
  totalMs: number,
): string {
  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;
  const lines: string[] = [
    "### OpenRin SDK Large-Scale SQL Stress Test Summary",
    "",
    `Dataset: ${DATASET_COUNTS.users.toLocaleString()} users, ${(DATASET_COUNTS.expiredSessions + DATASET_COUNTS.activeSessions).toLocaleString()} sessions (${DATASET_COUNTS.expiredSessions.toLocaleString()} exp / ${DATASET_COUNTS.activeSessions.toLocaleString()} active), ${DATASET_COUNTS.apiTokens.toLocaleString()} api_tokens, ${DATASET_COUNTS.oauthAccounts.toLocaleString()} oauth_accounts, ${DATASET_COUNTS.publicSettings + DATASET_COUNTS.privateSettings} site_settings (${DATASET_COUNTS.privateSettings}×~16KB priv), ${DATASET_COUNTS.pluginKv.toLocaleString()} plugin_kv, ${DATASET_COUNTS.pluginTables} plugin_tables, ${DATASET_COUNTS.notificationChannels} notification_channels, ${DATASET_COUNTS.siteAssets} site_assets (incl. 500KB \`data_base64\`).`,
    "",
    `Seed time: **${seedMs.toFixed(1)} ms** | Suite total: **${totalMs.toFixed(1)} ms** | Passed: **${passed}/${results.length}**${failed > 0 ? ` | Failed: **${failed}**` : ""}`,
    "",
    "| # | Scenario | Latency | RTTs | Queries | Wire Bytes | Status | Query Plan |",
    "| --- | --- | ---: | ---: | ---: | ---: | :---: | --- |",
  ];

  for (const r of results) {
    const status = r.passed ? "PASS" : "FAIL";
    const planCell = r.planSummary.replace(/\|/g, "\\|");
    lines.push(
      `| ${r.id} | ${r.name} | ${r.latencyMs.toFixed(2)} ms | ${r.rtts} | ${r.queries} | ${formatBytes(r.wireBytes)} | ${status} | \`${planCell}\` |`,
    );
  }

  const failures = results.filter((r) => !r.passed);
  if (failures.length > 0) {
    lines.push("", "#### Failures", "");
    for (const f of failures) {
      lines.push(`- **#${f.id} ${f.name}**: ${f.error ?? "Unknown error"}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

export function writeSummaryFile(path: string, markdown: string): void {
  writeFileSync(path, markdown, "utf8");
}

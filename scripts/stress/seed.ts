/// <reference types="bun" />
import { Database } from "bun:sqlite";
import { Buffer } from "node:buffer";
import { SETTING_KEYS } from "../../packages/core/src/index.ts";
import { BUNDLED_MIGRATIONS } from "../../packages/db/src/migrations.ts";
import { NOTIFICATIONS_MIGRATIONS } from "../../packages/plugin-notifications/src/migrations.ts";
import { sha256Hex } from "../../packages/server/src/infra/crypto.ts";

export interface SeedContext {
  sqlite: Database;
  nowIso: string;
  adminUserId: number;
  validMcpPat: string;
  invalidMcpPat: string;
  hotKvPluginId: string;
  expectedUserPrefixKeys: string[];
  expectedWildcardPrefixKeys: string[];
  ownedTablePluginId: string;
  ownedTableName: string;
  otherTablePluginId: string;
  largeAssetKey: string;
  largeAssetRawBytes: number;
  largeAssetBase64Bytes: number;
  publicSettingCount: number;
  privateSettingCount: number;
  expiredSessionCount: number;
  activeSessionCount: number;
  orphanPluginIds: string[];
  orphanKvCounts: Record<string, number>;
  enabledChannelCount: number;
  disabledChannelCount: number;
  seedMs: number;
}

/** Deterministic Mulberry32 PRNG */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const DATASET_COUNTS = {
  users: 2_000,
  expiredSessions: 16_000,
  activeSessions: 4_000,
  apiTokens: 2_000,
  oauthAccounts: 500,
  publicSettings: 250,
  privateSettings: 250,
  pluginKv: 5_000,
  pluginTables: 200,
  notificationChannels: 200,
  siteAssets: 50,
} as const;

export async function seedStressDatabase(): Promise<SeedContext> {
  const start = performance.now();
  const rng = createRng(20261220);
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA synchronous=OFF; PRAGMA journal_mode=MEMORY; PRAGMA temp_store=MEMORY;");

  // Apply all kernel + notifications migrations
  for (const mig of BUNDLED_MIGRATIONS) sqlite.exec(mig.sql);
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS d1_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      applied_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
    );
  `);
  const insertMig = sqlite.prepare("INSERT INTO d1_migrations (name) VALUES (?)");
  for (const mig of BUNDLED_MIGRATIONS) insertMig.run(mig.name);
  for (const mig of NOTIFICATIONS_MIGRATIONS) {
    sqlite.exec(mig.sql);
    insertMig.run(`plugin:notifications:${mig.name}`);
  }

  // Anchor timestamps relative to current wall-clock time so seeded active PATs/sessions
  // never expire on future dates when runtime handlers compare against Date.now().
  const nowMs = Math.floor(Date.now() / 1000) * 1000;
  const nowIso = new Date(nowMs).toISOString();
  const validMcpPat = "rin_pat_stress_valid_mcp_token_0001";
  const invalidMcpPat = "rin_pat_stress_invalid_mcp_token_9999";
  const validMcpHash = await sha256Hex(validMcpPat);

  const dirtyNames = [
    "  Alice   Zhang  ",
    "José María Núñez",
    "山田 太郎",
    "🚀 Launch User",
    "O'Brien & Co.",
    "مرحبا بك",
    "  \tTabby\nName  ",
    "Müller-Straße",
  ];
  const roles = ["member", "member", "member", "editor", "admin"];
  const statuses = ["active", "active", "active", "active", "banned"];

  sqlite.exec("BEGIN TRANSACTION;");
  try {
    // 1. 2,000 users
    const insertUser = sqlite.prepare(
      "INSERT INTO users (id, username, display_name, email, avatar_url, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (let i = 1; i <= DATASET_COUNTS.users; i++) {
      const role = i === 1 ? "admin" : roles[Math.floor(rng() * roles.length)]!;
      const status = i === 1 ? "active" : statuses[Math.floor(rng() * statuses.length)]!;
      const displayName = `${dirtyNames[i % dirtyNames.length]} #${i}`;
      const avatar = i % 2 === 0 ? `https://cdn.example.test/avatars/${i}.webp` : null;
      insertUser.run(
        i,
        `user_${i}`,
        displayName,
        `u${i}@example.test`,
        avatar,
        role,
        status,
        nowIso,
        nowIso,
      );
    }

    // 2. 20,000 sessions (16,000 expired, 4,000 active)
    const insertSession = sqlite.prepare(
      "INSERT INTO sessions (id, user_id, token_hash, mode, user_agent, ip_address, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (let i = 1; i <= DATASET_COUNTS.expiredSessions; i++) {
      const userId = 1 + Math.floor(rng() * DATASET_COUNTS.users);
      const expiredIso = new Date(nowMs - (i * 60_000 + 1_000)).toISOString();
      insertSession.run(
        `sess_exp_${i}`,
        userId,
        `hash_exp_${i}`,
        "cookie",
        "stress-agent",
        "127.0.0.1",
        expiredIso,
        nowIso,
      );
    }
    for (let i = 1; i <= DATASET_COUNTS.activeSessions; i++) {
      const userId = 1 + Math.floor(rng() * DATASET_COUNTS.users);
      const futureIso = new Date(nowMs + i * 60_000 + 3_600_000).toISOString();
      insertSession.run(
        `sess_act_${i}`,
        userId,
        `hash_act_${i}`,
        "cookie",
        "stress-agent",
        "127.0.0.1",
        futureIso,
        nowIso,
      );
    }

    // 3. 2,000 api_tokens (skewed across users, mixed expired/active)
    const insertToken = sqlite.prepare(
      "INSERT INTO api_tokens (id, user_id, name, token_hash, prefix, scopes_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    insertToken.run(
      1,
      1,
      "Stress MCP Admin PAT",
      validMcpHash,
      "rin_pat_",
      '["*"]',
      new Date(nowMs + 86_400_000).toISOString(),
      nowIso,
    );
    for (let i = 2; i <= DATASET_COUNTS.apiTokens; i++) {
      // Zipf-like skew toward first 25 users
      const userId = i % 3 === 0 ? 1 + (i % 25) : 1 + Math.floor(rng() * DATASET_COUNTS.users);
      const expiresAt =
        i % 4 === 0
          ? new Date(nowMs - 86_400_000 * ((i % 30) + 1)).toISOString()
          : i % 3 === 0
            ? null
            : new Date(nowMs + 86_400_000 * ((i % 90) + 1)).toISOString();
      insertToken.run(
        i,
        userId,
        `token-${i}`,
        `tok_hash_${i.toString(16).padStart(8, "0")}`,
        "rin_pat_",
        i % 5 === 0 ? '["read"]' : '["*"]',
        expiresAt,
        nowIso,
      );
    }

    // 4. 500 oauth_accounts (unique (user_id, provider) and (provider, provider_user_id))
    const insertOAuth = sqlite.prepare(
      "INSERT INTO oauth_accounts (user_id, provider, provider_user_id, created_at) VALUES (?, ?, ?, ?)",
    );
    const providers = ["github", "google", "oidc", "apple", "gitlab"];
    for (let i = 0; i < DATASET_COUNTS.oauthAccounts; i++) {
      const userId = 1 + (i % 250);
      const provider = providers[Math.floor(i / 250) % providers.length]!;
      insertOAuth.run(userId, provider, `${provider}_uid_${i}`, nowIso);
    }

    // 5. 500 site_settings (250 public small + 250 private ~16 KB secret JSON blobs)
    const insertSetting = sqlite.prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?)",
    );
    insertSetting.run(SETTING_KEYS.SITE_NAME, JSON.stringify("StressRin"), 1, nowIso);
    insertSetting.run(SETTING_KEYS.SITE_INITIALIZED, "true", 1, nowIso);
    insertSetting.run(SETTING_KEYS.CACHE_EPOCH, "42", 1, nowIso);
    insertSetting.run(SETTING_KEYS.MODULES_STATES, JSON.stringify({ mcp: true }), 1, nowIso);
    insertSetting.run(SETTING_KEYS.THEME_ACTIVE, JSON.stringify("classic"), 1, nowIso);
    for (let i = 6; i <= DATASET_COUNTS.publicSettings; i++) {
      insertSetting.run(`pub.setting.${i}`, JSON.stringify({ v: i, label: `p${i}` }), 1, nowIso);
    }
    const secretPayload = JSON.stringify({ secret: "s".repeat(16_300), rotatedAt: nowIso });
    insertSetting.run(
      SETTING_KEYS.PLUGIN_CONFIGS,
      JSON.stringify({
        "orphan-alpha": { token: "x".repeat(16_300) },
        "active-plugin": { ok: true },
      }),
      0,
      nowIso,
    );
    for (let i = 2; i <= DATASET_COUNTS.privateSettings; i++) {
      insertSetting.run(`priv.secret.${i}`, secretPayload, 0, nowIso);
    }

    // 6. 5,000 plugin_kv (skewed across 50 plugins, dirty uppercase + wildcard %/_ keys)
    const insertKv = sqlite.prepare(
      "INSERT INTO plugin_kv (plugin_id, key, value_json, updated_at) VALUES (?, ?, ?, ?)",
    );
    const hotKvPluginId = "plugin-01";
    const expectedUserPrefixKeys = [
      "user:alice",
      "user:bob",
      "user:charlie",
      "user:diana",
      "user:eve",
    ];
    const expectedWildcardPrefixKeys = ["a_b%1", "a_b%2", "a_b%exact"];
    const dirtyTraps = [
      ...expectedUserPrefixKeys,
      "USER:UPPER",
      "User:Mixed",
      "user;boundary",
      ...expectedWildcardPrefixKeys,
      "axb%trap",
      "a_bXtrap",
      "a_b100%",
      "a\\b%lit",
      "end\uFFFFx",
      "end\u{10000}",
      "max\u{10FFFF}tail",
    ];
    for (const k of dirtyTraps) {
      insertKv.run(hotKvPluginId, k, JSON.stringify({ k }), nowIso);
    }
    const orphanKvCounts: Record<string, number> = {
      "orphan-alpha": 12,
      "orphan-beta": 35,
    };
    for (let i = 0; i < orphanKvCounts["orphan-alpha"]!; i++) {
      insertKv.run("orphan-alpha", `cfg:${i}`, JSON.stringify(i), nowIso);
    }
    for (let i = 0; i < orphanKvCounts["orphan-beta"]!; i++) {
      insertKv.run("orphan-beta", `item:${i}`, JSON.stringify(i), nowIso);
    }
    let kvInserted = dirtyTraps.length + 12 + 35;
    let seq = 0;
    while (kvInserted < DATASET_COUNTS.pluginKv) {
      const pidIdx = seq % 10 < 5 ? 1 + (seq % 5) : 1 + Math.floor(rng() * 48);
      const pid = `plugin-${String(pidIdx).padStart(2, "0")}`;
      const prefix = seq % 7 === 0 ? "META:" : seq % 11 === 0 ? "wild_%" : "entry:";
      const key = `${prefix}${seq}`;
      insertKv.run(pid, key, JSON.stringify({ seq }), nowIso);
      kvInserted += 1;
      seq += 1;
    }

    // 7. 200 plugin_tables across 50 plugins (incl. orphan-alpha)
    const insertTable = sqlite.prepare(
      "INSERT INTO plugin_tables (plugin_id, table_name, created_at) VALUES (?, ?, ?)",
    );
    const ownedTablePluginId = "plugin-01";
    const ownedTableName = "plugin_01_items";
    const otherTablePluginId = "plugin-02";
    insertTable.run(ownedTablePluginId, ownedTableName, nowIso);
    insertTable.run("orphan-alpha", "plugin_orphan_alpha_data", nowIso);
    insertMig.run("plugin:orphan-alpha:0001_init.sql");
    insertMig.run("plugin:orphan-alpha:0002_idx.sql");
    for (let i = 3; i <= DATASET_COUNTS.pluginTables; i++) {
      const pid = `plugin-${String(1 + (i % 49)).padStart(2, "0")}`;
      const tbl = `plugin_${String(1 + (i % 49)).padStart(2, "0")}_t${i}`;
      insertTable.run(pid, tbl, nowIso);
    }

    // 8. 200 notification_channels (mixed enabled/disabled)
    const insertChannel = sqlite.prepare(
      "INSERT INTO notification_channels (id, name, provider_id, enabled, events_json, config_json, templates_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    let enabledChannelCount = 0;
    let disabledChannelCount = 0;
    for (let i = 1; i <= DATASET_COUNTS.notificationChannels; i++) {
      const enabled = i % 2 === 1 ? 1 : 0;
      if (enabled) enabledChannelCount += 1;
      else disabledChannelCount += 1;
      const providerId =
        i === 1
          ? "stress-email-primary"
          : i === 3
            ? "stress-email-backup"
            : i % 3 === 0
              ? "webhook"
              : "noop-provider";
      const eventsJson = i === 1 || i === 3 ? '["comment.replied"]' : '["other.event"]';
      insertChannel.run(
        i,
        `Channel ${i}`,
        providerId,
        enabled,
        eventsJson,
        "{}",
        "{}",
        nowIso,
        nowIso,
      );
    }

    // 9. 50 site_assets (incl. a 500 KB data_base64 asset)
    const insertAsset = sqlite.prepare(
      "INSERT INTO site_assets (key, content_type, data_base64, size_bytes, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    const largeAssetKey = "_site/hero-500k.bin";
    const largeAssetRawBytes = 375_000; // 375,000 raw -> exactly 500,000 base64 chars (~500 KB)
    const largeBase64 = Buffer.alloc(largeAssetRawBytes, 0x5a).toString("base64");
    insertAsset.run(
      largeAssetKey,
      "application/octet-stream",
      largeBase64,
      largeAssetRawBytes,
      nowIso,
    );
    const smallBase64 = Buffer.from("tiny-asset-payload").toString("base64");
    for (let i = 2; i <= DATASET_COUNTS.siteAssets; i++) {
      insertAsset.run(`_site/asset-${i}.bin`, "application/octet-stream", smallBase64, 18, nowIso);
    }

    sqlite.exec("COMMIT;");
    // Create the real orphan table so sqlite_master reports it cleanly
    sqlite.exec("CREATE TABLE plugin_orphan_alpha_data (id INTEGER PRIMARY KEY);");

    return {
      sqlite,
      nowIso,
      adminUserId: 1,
      validMcpPat,
      invalidMcpPat,
      hotKvPluginId,
      expectedUserPrefixKeys,
      expectedWildcardPrefixKeys,
      ownedTablePluginId,
      ownedTableName,
      otherTablePluginId,
      largeAssetKey,
      largeAssetRawBytes,
      largeAssetBase64Bytes: largeBase64.length,
      publicSettingCount: DATASET_COUNTS.publicSettings,
      privateSettingCount: DATASET_COUNTS.privateSettings,
      expiredSessionCount: DATASET_COUNTS.expiredSessions,
      activeSessionCount: DATASET_COUNTS.activeSessions,
      orphanPluginIds: ["orphan-alpha", "orphan-beta"],
      orphanKvCounts,
      enabledChannelCount,
      disabledChannelCount,
      seedMs: performance.now() - start,
    };
  } catch (err) {
    try {
      sqlite.exec("ROLLBACK;");
    } catch {
      // Ignore rollback error
    }
    throw err;
  }
}

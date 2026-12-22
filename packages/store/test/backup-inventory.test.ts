import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { initSchemaMigrationsTable } from "../src/migrations/schema-migrations.ts";
import { Repository } from "../src/repository.ts";
import {
  BACKUP_INVENTORY,
  BACKUP_SYSTEM_STATE_WHITELIST,
  backupInventoryEntry,
  isBackupWhitelistedSystemKey,
} from "../src/backup-inventory.ts";

/**
 * 平台内容备份清单守卫（P1-5 线B）。
 *
 * 冷备此前只导 categories+sites 两张表：新增平台表（site_relations、collections…）
 * 没有任何守卫提醒它进备份，恢复后关系/合集/插件静默缺失。这组用例遍历真实库
 * sqlite_master：每张非内部表必须在 backup-inventory 里显式声明备份处置
 * （full / derived-exclude / whitelist-keys / never），未声明即红——
 * 「不进备份」可以，但必须是有理由的显式决定，不能是遗忘。
 */
function isInternalTable(name: string): boolean {
  if (name.startsWith("sqlite_")) return true;
  if (name.endsWith("_data") || name.endsWith("_idx") || name.endsWith("_content") || name.endsWith("_docsize") || name.endsWith("_config")) return true;
  if (name.endsWith("_vec") || name.endsWith("_fts")) return true;
  return false;
}

describe("平台内容备份清单覆盖真实库", () => {
  let db: Db;
  let repo: Repository;
  let tables: string[];

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    // _schema_migrations 由版本化迁移运行时建表：显式初始化，让守卫覆盖台账表
    await initSchemaMigrationsTable(db);
    repo = new Repository(db);
    const rows = await repo.raw("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
    tables = rows.map((r) => String(r.name));
  });

  afterAll(async () => {
    await db.close();
  });

  it("每张非内部表都已声明备份处置（未声明即红）", () => {
    // 防空跑：迁移失败时 sqlite_master 只有系统表，循环会「零命中通过」
    expect(tables.length).toBeGreaterThan(40);
    const undeclared: string[] = [];
    for (const table of tables) {
      if (isInternalTable(table) || !/^[a-z0-9_]+$/i.test(table)) continue;
      if (!backupInventoryEntry(table)) undeclared.push(table);
    }
    expect(
      undeclared,
      "以下表未在 backup-inventory.ts 声明备份处置（新表进库必须先决定进不进冷备）：\n" + undeclared.join("\n"),
    ).toEqual([]);
  });

  it("清单登记的表都真实存在（防拼写错误）", () => {
    for (const entry of BACKUP_INVENTORY) {
      expect(tables, "清单登记了不存在的表：" + entry.table).toContain(entry.table);
    }
  });

  it("full 域必须声明导出字段与恢复方式（声明即承诺往返）", () => {
    for (const entry of BACKUP_INVENTORY) {
      if (entry.mode === "full") {
        expect(entry.exportField, entry.table + " 是 full 但没声明 exportField").toBeTruthy();
        expect(entry.restoreNote, entry.table + " 是 full 但没写恢复方式").toBeTruthy();
      }
      if (entry.mode === "derived-exclude") {
        expect(entry.note, entry.table + " 派生排除必须写明重算来源").toMatch(/重算|派生|刷新|重建/);
      }
    }
  });

  it("system_states 走键白名单：密钥信封默认排除", () => {
    const entry = backupInventoryEntry("system_states");
    expect(entry?.mode).toBe("whitelist-keys");
    expect(BACKUP_SYSTEM_STATE_WHITELIST.length).toBeGreaterThan(0);
    // LLM 配置含 apiKeyEnc 加密信封：默认绝不进逻辑备份（recon-p15 同型猎取 4）
    expect(isBackupWhitelistedSystemKey("ai.llm.config.v1")).toBe(false);
    expect(isBackupWhitelistedSystemKey("crawl.moderation.policy.v1")).toBe(true);
  });

  it("迁移来源仅随物理快照保留，逻辑备份只带业务分面", () => {
    const provenance = backupInventoryEntry("_site_facets_lang_v2_provenance");
    expect(provenance?.mode).toBe("never");
    expect(provenance?.note).toMatch(/物理快照/);
    expect(backupInventoryEntry("site_facets")?.mode).toBe("full");
  });

  it("冷备核心域齐全：关系/标签/合集/插件都在 full", () => {
    for (const table of ["categories", "sites", "site_relations", "tags", "tag_aliases", "site_tags", "site_facets", "collections", "collection_items", "plugins", "plugin_versions"]) {
      expect(backupInventoryEntry(table)?.mode, table + " 应为 full").toBe("full");
    }
  });

  it("plugin_taps 进冷备往返：采集→删行→恢复重建且租约清零（P14-C2 新表补声明）", async () => {
    expect(backupInventoryEntry("plugin_taps")?.mode).toBe("full");
    expect(backupInventoryEntry("query_site_ctr")?.mode).toBe("derived-exclude");
    const now = Date.now();
    await repo.run(
      `INSERT INTO plugin_taps (id, name, url, url_normalized, description, enabled, plugin_count, last_synced_at, sync_locked_until, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, 7, ?, ?, ?, ?)`,
      ["tap-backup-1", "备份测试源", "https://example.com/tap.json", "https://example.com/tap.json", "往返测试", now - 1000, now + 60_000, now - 2000, now - 500],
    );
    const domains = await repo.collectBackupDomains();
    const tap = (domains.pluginTaps ?? []).find((t) => t.id === "tap-backup-1");
    expect(tap).toMatchObject({ name: "备份测试源", urlNormalized: "https://example.com/tap.json", pluginCount: 7 });

    await repo.run("DELETE FROM plugin_taps WHERE id = ?", ["tap-backup-1"]);
    expect(await repo.countBackupDomainWork(domains, new Map())).toBeGreaterThan(0);
    const counts = await repo.restoreBackupDomains(domains, new Map());
    expect(counts.pluginTaps).toBeGreaterThanOrEqual(1);
    const rows = await repo.raw("SELECT name, plugin_count, sync_locked_until FROM plugin_taps WHERE id = ?", ["tap-backup-1"]);
    expect(rows[0]).toMatchObject({ name: "备份测试源", plugin_count: 7, sync_locked_until: null });
    // 恢复后同包再探：无工作（幂等短路口径）
    expect(await repo.countBackupDomainWork(domains, new Map())).toBe(0);
  });
});

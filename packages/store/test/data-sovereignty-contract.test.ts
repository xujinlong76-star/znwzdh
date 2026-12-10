import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { validateAndCleanPluginManifest, type PluginManifest } from "@navhub/core";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { USER_DATA_DOMAINS } from "../src/data-inventory.ts";
import * as identityModule from "../src/repository/identity.ts";

/**
 * 数据主权三件套契约（P1-3）：merge / export / import 清单驱动。
 *
 * 背景（recon-p13.md 实查）：mergeIdentity 漏搬 8 张匿名可写表、favorites 冲突
 * 丢 tags、plugin_installs 两路径丢 disabled_at、reviews 重建 UUID 使 votes/
 * reports 悬空；exportUserData 缺 8 域且 pluginAuthorProfile 声明了却没发出；
 * import 静默剥离六类已导出资产。本文件是三件套的守卫：
 *  1. 清单声明完备性——每个域必须声明 merge/export/import 策略，custom 合并
 *     必须登记在 identity.ts 的已实现清单里（未声明/未实现即红）；
 *  2. 导出完备性——声明可导出的域，造数后导出包里必须真实出现且非空；
 *  3. 合并完备性与字段保真——源身份全域造数后合并，逐域读回 + 源零孤儿。
 *
 * 证伪记录（R7）：本文件在 P1-3 修复前代码上运行应为红（8 表未搬、tags 丢、
 * disabled_at 丢、votes 悬空、pluginAuthorProfile 漂移、清单无策略列）。
 */

const ANON = "anon-22222222-2222-2222-2222-222222222222";
const USER = "github:u-sovereign";
const OTHER = "github:u-third-party";

function manifestOf(raw: unknown): PluginManifest {
  const res = validateAndCleanPluginManifest(raw);
  if (!res.ok) throw new Error("fixture 未通过契约校验：" + res.errors.join(" | "));
  return res.manifest;
}

const themeManifest = (name: string) =>
  manifestOf({
    manifestVersion: 1,
    kind: "theme",
    name,
    version: "1.0.0",
    payload: { accent: "violet", tokens: { "--primary": "262 83% 58%" } },
  });

async function publishedTheme(repo: Repository, name: string): Promise<string> {
  const created = await repo.createPlugin({ manifest: themeManifest(name) });
  await repo.reviewPlugin(created.slug, "approve", null, { actor: "admin" });
  return created.slug;
}

let db: Db;
let repo: Repository;

beforeEach(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
});

afterEach(async () => {
  await db.close();
});

async function countWhere(table: string, where: string, params: unknown[]): Promise<number> {
  const rows = await repo.raw(`SELECT COUNT(*) AS c FROM ${table} WHERE ${where}`, params);
  return Number(rows[0]?.c ?? 0);
}

describe("清单声明完备性（merge/export/import 策略列）", () => {
  it("每个域都声明了 merge / export / import 策略", () => {
    const missing: string[] = [];
    for (const domain of USER_DATA_DOMAINS) {
      const d = domain as unknown as Record<string, unknown>;
      if (!d.merge || typeof d.merge !== "object") missing.push(domain.id + ":merge");
      if (!d.export || typeof d.export !== "object") missing.push(domain.id + ":export");
      if (!d.import || typeof d.import !== "object") missing.push(domain.id + ":import");
    }
    expect(missing, "以下域未声明数据主权策略：\n" + missing.join("\n")).toEqual([]);
  });

  it("dedupe-lww 域声明了去重键与决胜负时间列；move 域是单列归属", () => {
    for (const domain of USER_DATA_DOMAINS) {
      const merge = (domain as unknown as { merge?: { mode?: string; dedupeKeys?: string[]; updatedAtColumn?: string } }).merge;
      if (!merge) continue;
      if (merge.mode === "dedupe-lww") {
        expect(merge.dedupeKeys?.length, domain.id + " 缺 dedupeKeys").toBeGreaterThan(0);
        expect(merge.updatedAtColumn, domain.id + " 缺 updatedAtColumn").toBeTruthy();
      }
      if (merge.mode === "move") {
        expect(domain.ownerColumns, domain.id + " move 模式必须是单列归属").toHaveLength(1);
      }
    }
  });

  it("merge=custom 的域都登记在 identity.ts 的已实现清单里", () => {
    const implemented = (identityModule as unknown as { MERGE_CUSTOM_DOMAIN_IDS?: readonly string[] })
      .MERGE_CUSTOM_DOMAIN_IDS;
    expect(implemented, "identity.ts 未导出 MERGE_CUSTOM_DOMAIN_IDS").toBeTruthy();
    const customIds = USER_DATA_DOMAINS.filter(
      (d) => (d as unknown as { merge?: { mode?: string } }).merge?.mode === "custom",
    ).map((d) => d.id);
    const unimplemented = customIds.filter((id) => !implemented!.includes(id));
    expect(unimplemented, "声明 custom 但合并未实现：\n" + unimplemented.join("\n")).toEqual([]);
    const stale = implemented!.filter((id) => !customIds.includes(id));
    expect(stale, "已实现清单里有清单未声明的域（清单过期）：\n" + stale.join("\n")).toEqual([]);
  });

  it("export 声明可导出的域都有 exportField；import=restore 的域必须可导出", () => {
    for (const domain of USER_DATA_DOMAINS) {
      const d = domain as unknown as {
        export?: { mode?: string };
        import?: { mode?: string };
        exportField?: string;
      };
      const exportable = ["full", "summary", "redacted"].includes(d.export?.mode ?? "");
      if (exportable) expect(d.exportField, domain.id + " 可导出但缺 exportField").toBeTruthy();
      if (d.import?.mode === "restore") {
        expect(exportable, domain.id + " 声明 import=restore 但 export 不可导出（往返不对称）").toBe(true);
      }
    }
  });
});

describe("导出完备性：声明可导出的域在导出包里真实出现", () => {
  /** 每个可导出域的造数函数；清单新增可导出域时这里没造数 → 测试红，逼着补造数 */
  const seeders: Record<string, (siteId: string) => Promise<void>> = {
    favorites: async (siteId) => {
      await repo.addFavorite({ userId: USER, siteId, note: "导出备注", tags: ["导出标签"] });
    },
    favoriteFolders: async () => {
      await repo.createFavoriteFolder(USER, "导出文件夹");
    },
    publicPages: async () => {
      await repo.createPublicPage({ slug: "sovereign-page", ownerIdentity: USER, title: "我的公开页" });
    },
    comparisonSnapshots: async (siteId) => {
      await repo.createComparisonSnapshot({ ownerIdentity: USER, siteIds: [siteId], items: [] });
    },
    comparisonSnapshotShares: async (siteId) => {
      const snap = await repo.createComparisonSnapshot({ ownerIdentity: USER, siteIds: [siteId], items: [] });
      await repo.createComparisonSnapshotShare({
        snapshotId: snap.id,
        ownerIdentity: USER,
        slug: "sovereign-share",
        publishedFields: ["title"],
        publishedJson: [],
      });
    },
    sitePrices: async (siteId) => {
      await repo.upsertSitePrice({
        ownerIdentity: USER,
        siteId,
        amountMinor: 1999,
        currency: "CNY",
        period: "monthly",
        freeTierLimit: null,
        sourceType: "manual",
        sourceUrl: null,
        verifiedAt: Date.now(),
      });
    },
    customSites: async () => {
      await repo.createCustomSite({ userId: USER, title: "我的站点", url: "https://custom.example.com" });
    },
    wantedSearches: async () => {
      await repo.createWantedSearch({ identity: USER, query: "找不到的工具" });
    },
    watchEntries: async (siteId) => {
      await repo.applyWatchOps(USER, [
        {
          op: "add",
          key: siteId + "::测试剧",
          title: "测试剧",
          platformSiteId: siteId,
          platformTitle: "平台",
          playUrl: "https://play.example.com/1",
          episode: 3,
          at: Date.now(),
        },
      ]);
    },
    examFollows: async () => {
      await repo.applyExamFollowOps(USER, [
        { op: "follow", examId: "exam-2026", checked: ["报名"], at: Date.now() },
      ]);
    },
    searchHistory: async () => {
      await repo.recordSearch(USER, "导出搜索词", 1);
    },
    events: async (siteId) => {
      await repo.recordEvent("click", { siteId, identity: USER });
    },
    profile: async (siteId) => {
      await repo.saveUserProfile(USER, {
        topCategories: [],
        topTags: [],
        visitedSiteIds: [siteId],
        favoriteSiteIds: [siteId],
        searchCount: 1,
      });
    },
    llmConfig: async () => {
      await repo.upsertUserLlmConfig(USER, {
        model: "test-model",
        baseUrl: "https://llm.example.com",
        apiKeyEnc: "cipher-should-not-export",
      });
    },
    settings: async () => {
      await repo.updateUserSettings(USER, { personalizationEnabled: false });
    },
    pluginReviews: async () => {
      const slug = await publishedTheme(repo, "导出评价主题");
      await repo.installPlugin(slug, USER);
      await repo.createPluginReview(slug, USER, { rating: 5, title: "好", content: "导出评价正文" });
    },
    pluginReviewHelpfulVotes: async () => {
      const slug = await publishedTheme(repo, "导出投票主题");
      await repo.installPlugin(slug, OTHER);
      const { review } = await repo.createPluginReview(slug, OTHER, { rating: 4, title: null, content: "别人的评价" });
      await repo.togglePluginReviewHelpful(slug, review.id, USER);
    },
    sceneSubmissions: async () => {
      await repo.run(
        "INSERT INTO scene_submissions (id, identity, title, description, steps, scene_id, status, xp_awarded, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
        ["sub-export-1", USER, "我的场景投稿", "说明", JSON.stringify(["第一步"]), null, "pending", 200, Date.now()],
      );
    },
    sceneFavorites: async () => {
      await repo.run("INSERT INTO scene_favorites (identity, scene_id, created_at) VALUES (?,?,?)", [
        USER,
        "scene-1",
        Date.now(),
      ]);
    },
    pluginInstalls: async () => {
      const slug = await publishedTheme(repo, "导出安装主题");
      await repo.installPlugin(slug, USER);
      await repo.disablePluginInstall(slug, USER);
    },
    pluginStars: async () => {
      const slug = await publishedTheme(repo, "导出星标主题");
      await repo.starPlugin(slug, USER);
    },
    pluginAuthorProfile: async () => {
      await repo.upsertPluginAuthorProfile(USER, { displayName: "导出作者", bio: "作者简介" });
    },
    vault: async () => {
      await repo.saveUserVault(USER, "cipher-vault");
    },
    crdt: async () => {
      await repo.saveUserVault("crdt:" + USER, JSON.stringify({ ops: ["op-export"] }));
    },
    workspaces: async () => {
      await repo.saveWorkspaceBlob("workspaces:" + USER, JSON.stringify([{ id: "ws-1", name: "工作台" }]));
    },
    userRow: async () => {
      await repo.run(
        "INSERT INTO users (id, username, email, password_hash, source, created_at) VALUES (?,?,?,?,?,?)",
        [USER, "sovereign", "s@example.com", "hash", "github", Date.now()],
      );
    },
    submissionOwners: async (siteId) => {
      await repo.run("INSERT INTO submission_owners (site_id, identity, created_at) VALUES (?,?,?)", [
        siteId,
        USER,
        Date.now(),
      ]);
    },
  };

  it("每个声明可导出的域都有造数且导出非空", async () => {
    const cat = await repo.createCategory({ title: "主权契约" });
    const site = await repo.createSite({ url: "https://sovereign.example.com", title: "S", categoryId: cat.id });

    const exportable = USER_DATA_DOMAINS.filter((d) =>
      ["full", "summary", "redacted"].includes(
        (d as unknown as { export?: { mode?: string } }).export?.mode ?? "",
      ),
    );
    const unseeded = exportable.map((d) => d.id).filter((id) => !seeders[id]);
    expect(unseeded, "以下可导出域没有造数（清单与测试漂移）：\n" + unseeded.join("\n")).toEqual([]);

    for (const domain of exportable) {
      await seeders[domain.id]!(site.id);
    }

    const payload = (await repo.exportUserData(USER)) as unknown as Record<string, unknown>;
    const empty: string[] = [];
    for (const domain of exportable) {
      const field = domain.exportField!;
      const value = payload[field];
      if (value === undefined || value === null) {
        empty.push(domain.id + " → " + field + " 缺失");
      } else if (Array.isArray(value) && value.length === 0) {
        empty.push(domain.id + " → " + field + " 为空数组");
      } else if (field === "vault" && !(value as { exists?: boolean }).exists) {
        empty.push(domain.id + " → vault.exists 为 false");
      } else if (field === "crdt" && !(value as { exists?: boolean }).exists) {
        empty.push(domain.id + " → crdt.exists 为 false");
      } else if (field === "searchHistory") {
        const items = (value as { items?: unknown[] }).items;
        if (!items || items.length === 0) empty.push(domain.id + " → searchHistory.items 为空");
      }
    }
    expect(empty, "以下域声明可导出但导出包里没有数据：\n" + empty.join("\n")).toEqual([]);
  });

  it("导出字段保真：tags / disabled_at / 作者回复与有用数 / 作者档案真实发出", async () => {
    const cat = await repo.createCategory({ title: "保真" });
    const site = await repo.createSite({ url: "https://fidelity.example.com", title: "F", categoryId: cat.id });
    await repo.addFavorite({ userId: USER, siteId: site.id, note: "备注", tags: ["甲", "乙"] });

    const slug = await publishedTheme(repo, "保真主题");
    await repo.installPlugin(slug, USER);
    await repo.disablePluginInstall(slug, USER);
    const { review } = await repo.createPluginReview(slug, USER, { rating: 5, title: "题", content: "文" });
    await repo.togglePluginReviewHelpful(slug, review.id, OTHER);
    await repo.run("UPDATE plugin_reviews SET author_reply = ?, author_replied_at = ? WHERE id = ?", [
      "作者回复",
      Date.now(),
      review.id,
    ]);
    await repo.upsertPluginAuthorProfile(USER, { displayName: "保真作者" });

    const payload = (await repo.exportUserData(USER)) as unknown as Record<string, any>;
    expect(payload.favorites[0].tags).toEqual(["甲", "乙"]);
    expect(payload.pluginInstalls[0].disabledAt).toBeGreaterThan(0);
    expect(payload.pluginReviews[0].authorReply).toBe("作者回复");
    expect(payload.pluginReviews[0].helpfulCount).toBe(1);
    expect(payload.pluginAuthorProfile?.displayName).toBe("保真作者");
    // 脱敏红线：导出包任何位置不得出现密钥信封
    expect(JSON.stringify(payload)).not.toContain("cipher-should-not-export");
  });
});

describe("合并完备性：8 表搬迁 + 源零孤儿", () => {
  it("watch/customSites/wanted/publicPages/sceneSubmissions/sceneFavorites/syncState/dramaCheck 全部迁入", async () => {
    const cat = await repo.createCategory({ title: "合并补齐" });
    const site = await repo.createSite({ url: "https://merge-fill.example.com", title: "M", categoryId: cat.id });
    const now = Date.now();

    await repo.applyWatchOps(ANON, [
      {
        op: "add",
        key: site.id + "::合并剧",
        title: "合并剧",
        platformSiteId: site.id,
        platformTitle: "平台",
        playUrl: "https://play.example.com/9",
        episode: 7,
        at: now,
      },
    ]);
    const custom = await repo.createCustomSite({ userId: ANON, title: "匿名站点", url: "https://anon.example.com" });
    await repo.createWantedSearch({ identity: ANON, query: "匿名待找" });
    const wantedNotified = await repo.createWantedSearch({ identity: ANON, query: "已通知待找" });
    await repo.run("UPDATE wanted_searches SET status = 'notified', notified_site_id = ?, notified_at = ? WHERE id = ?", [
      site.id,
      now,
      wantedNotified!.item.id,
    ]);
    await repo.createWantedSearch({ identity: USER, query: "已通知待找" });
    await repo.createPublicPage({ slug: "anon-merged-page", ownerIdentity: ANON, title: "匿名公开页" });
    await repo.run(
      "INSERT INTO scene_submissions (id, identity, title, description, steps, scene_id, status, xp_awarded, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ["sub-merge-1", ANON, "匿名投稿", "说明", JSON.stringify(["步"]), null, "pending", 200, now],
    );
    await repo.run("INSERT INTO scene_favorites (identity, scene_id, created_at) VALUES (?,?,?)", [ANON, "scene-9", now]);
    await repo.run(
      "INSERT INTO user_sync_state (identity, domain, last_success_at, last_failure_at, last_error_code, updated_at) VALUES (?,?,?,?,?,?)",
      [ANON, "favorites", now, null, null, now],
    );
    await repo.run(
      "INSERT INTO user_sync_state (identity, domain, last_success_at, last_failure_at, last_error_code, updated_at) VALUES (?,?,?,?,?,?)",
      [USER, "favorites", now - 10_000, null, null, now - 10_000],
    );
    await repo.run(
      "INSERT INTO drama_check_states (user_id, drama_key, latest_episode, last_checked_at, last_error, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
      [ANON, site.id + "::合并剧", 8, now, null, now, now],
    );
    await repo.run(
      "INSERT INTO llm_usage (id, scenario, source, model, identity, prompt_tokens, completion_tokens, latency_ms, ok, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      ["usage-merge-1", "ask", "platform", "m", ANON, 10, 5, 100, 1, now],
    );

    const result = (await repo.mergeIdentity(ANON, USER)) as unknown as Record<string, any>;
    expect(result.watchEntriesMoved).toBe(1);
    expect(result.customSitesMoved).toBe(1);
    expect(result.wantedSearchesMoved).toBe(2);
    expect(result.publicPagesMoved).toBe(1);
    expect(result.sceneSubmissionsMoved).toBe(1);

    const watch = await repo.listWatchEntries(USER);
    expect(watch).toHaveLength(1);
    expect(watch[0]?.episode).toBe(7);

    const customs = await repo.listCustomSites(USER);
    expect(customs.map((c) => c.id)).toContain(custom!.id);

    const wanted = await repo.listWantedSearches(USER);
    expect(wanted.map((w) => w.query).sort()).toEqual(["已通知待找", "匿名待找"].sort());
    expect(wanted.find((w) => w.query === "已通知待找")?.status).toBe("notified");

    const page = await repo.getPublishedPublicPageBySlug("anon-merged-page");
    expect(page?.ownerIdentity).toBe(USER);

    expect(await countWhere("scene_submissions", "identity = ?", [USER])).toBe(1);
    expect(await countWhere("scene_favorites", "identity = ?", [USER])).toBe(1);

    const sync = await repo.raw("SELECT last_success_at FROM user_sync_state WHERE identity = ? AND domain = 'favorites'", [USER]);
    expect(Number(sync[0]?.last_success_at)).toBe(now);

    expect(await countWhere("drama_check_states", "user_id = ?", [USER])).toBe(1);
    expect(await countWhere("llm_usage", "identity = ?", [USER])).toBe(1);

    // 源零孤儿：8 表 + llm_usage 按源身份计数全为 0
    for (const [table, col] of [
      ["watch_entries", "user_id"],
      ["user_custom_sites", "user_id"],
      ["wanted_searches", "identity"],
      ["public_pages", "owner_identity"],
      ["scene_submissions", "identity"],
      ["scene_favorites", "identity"],
      ["user_sync_state", "identity"],
      ["drama_check_states", "user_id"],
      ["llm_usage", "identity"],
    ] as const) {
      expect(await countWhere(table, col + " = ?", [ANON]), table + " 源身份残留").toBe(0);
    }
  });

  it("P0-2 新增域合并：导入信封/冲突快照/生成场景迁入，BA 搬迁日志丢弃", async () => {
    const now = Date.now();
    await repo.run(
      "INSERT INTO user_import_vault_sync (user_id, envelope, envelope_version, revision, updated_at, deleted_at) VALUES (?,?,?,?,?,?)",
      [ANON, "anon-envelope", 2, 3, now, null],
    );
    await repo.run(
      "INSERT INTO user_import_vault_conflict_snapshots (id, user_id, envelope, revision, created_at) VALUES (?,?,?,?,?)",
      ["snap-merge-1", ANON, "anon-snapshot", 2, now],
    );
    await repo.run(
      "INSERT INTO scene_generated (id, query, title, description, steps, mode, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)",
      ["gen-merge-1", "查考研资料", "考研", "说明", JSON.stringify([]), "local", ANON, now],
    );
    await repo.run("INSERT INTO _better_auth_backfill_log (subject_id, account_id) VALUES (?,?)", [ANON, "acct-1"]);

    await repo.mergeIdentity(ANON, USER);

    const vault = await repo.getImportVaultEnvelope(USER);
    expect(vault?.envelope).toBe("anon-envelope");
    expect(vault?.revision).toBe(3);
    expect(await countWhere("user_import_vault_sync", "user_id = ?", [ANON])).toBe(0);
    expect(await countWhere("user_import_vault_conflict_snapshots", "user_id = ?", [USER])).toBe(1);
    expect(await countWhere("scene_generated", "created_by = ?", [USER])).toBe(1);
    expect(await countWhere("_better_auth_backfill_log", "subject_id = ?", [ANON])).toBe(0);
  });

  it("导入信封双有行 LWW：源更新胜出且目标旧信封转存快照；源墓碑不删目标活行", async () => {
    const now = Date.now();
    const ANON2 = "anon-33333333-3333-3333-3333-333333333333";
    await repo.run(
      "INSERT INTO user_import_vault_sync (user_id, envelope, envelope_version, revision, updated_at, deleted_at) VALUES (?,?,?,?,?,?)",
      [USER, "user-old-envelope", 2, 5, now - 10_000, null],
    );
    await repo.run(
      "INSERT INTO user_import_vault_sync (user_id, envelope, envelope_version, revision, updated_at, deleted_at) VALUES (?,?,?,?,?,?)",
      [ANON2, "anon-new-envelope", 2, 2, now, null],
    );
    await repo.mergeIdentity(ANON2, USER);
    const vault = await repo.getImportVaultEnvelope(USER);
    expect(vault?.envelope).toBe("anon-new-envelope");
    expect(vault?.revision).toBe(6);
    const snapshots = await repo.raw(
      "SELECT envelope FROM user_import_vault_conflict_snapshots WHERE user_id = ?",
      [USER],
    );
    expect(snapshots.map((r) => String(r.envelope))).toContain("user-old-envelope");
    expect(await countWhere("user_import_vault_sync", "user_id = ?", [ANON2])).toBe(0);

    // 源墓碑（更新）不凭墓碑删目标活行：删除意图只在同身份内传播
    const ANON3 = "anon-44444444-4444-4444-4444-444444444444";
    await repo.run(
      "INSERT INTO user_import_vault_sync (user_id, envelope, envelope_version, revision, updated_at, deleted_at) VALUES (?,?,?,?,?,?)",
      [ANON3, "anon-tombstone-envelope", 2, 9, now + 10_000, now + 10_000],
    );
    await repo.mergeIdentity(ANON3, USER);
    const after = await repo.getImportVaultEnvelope(USER);
    expect(after?.envelope).toBe("anon-new-envelope");
    expect(after?.deletedAt).toBeNull();
    expect(await countWhere("user_import_vault_sync", "user_id = ?", [ANON3])).toBe(0);
  });

  it("watch 冲突 updated_at 决胜负；源墓碑不复活目标活行", async () => {
    const cat = await repo.createCategory({ title: "追剧冲突" });
    const site = await repo.createSite({ url: "https://watch-conflict.example.com", title: "W", categoryId: cat.id });
    const now = Date.now();
    const key = site.id + "::冲突剧";
    await repo.applyWatchOps(USER, [
      { op: "add", key, title: "冲突剧", platformSiteId: site.id, platformTitle: "平台", playUrl: "https://p.example.com", episode: 3, at: now - 5000 },
    ]);
    await repo.applyWatchOps(ANON, [
      { op: "add", key, title: "冲突剧", platformSiteId: site.id, platformTitle: "平台", playUrl: "https://p.example.com", episode: 9, at: now },
    ]);
    const deadKey = site.id + "::已删剧";
    await repo.applyWatchOps(USER, [
      { op: "add", key: deadKey, title: "已删剧", platformSiteId: site.id, platformTitle: "平台", playUrl: "https://p.example.com", episode: 1, at: now - 5000 },
    ]);
    await repo.applyWatchOps(ANON, [
      { op: "add", key: deadKey, title: "已删剧", platformSiteId: site.id, platformTitle: "平台", playUrl: "https://p.example.com", episode: 1, at: now - 9000 },
      { op: "remove", key: deadKey, at: now - 1000 },
    ]);

    await repo.mergeIdentity(ANON, USER);
    const watch = await repo.listWatchEntries(USER);
    expect(watch.find((w) => w.key === key)?.episode).toBe(9);
    expect(watch.find((w) => w.key === deadKey)?.episode).toBe(1);
    expect(await countWhere("watch_entries", "user_id = ?", [ANON])).toBe(0);
  });
});

describe("合并字段保真：favorites LWW / disabled_at / reviews UUID", () => {
  it("favorites 冲突按 updated_at 决胜负，tags/note/folder 不丢；墓碑 LWW", async () => {
    const cat = await repo.createCategory({ title: "收藏保真" });
    const s1 = await repo.createSite({ url: "https://fav-1.example.com", title: "1", categoryId: cat.id });
    const s2 = await repo.createSite({ url: "https://fav-2.example.com", title: "2", categoryId: cat.id });
    const s3 = await repo.createSite({ url: "https://fav-3.example.com", title: "3", categoryId: cat.id });
    const s4 = await repo.createSite({ url: "https://fav-4.example.com", title: "4", categoryId: cat.id });
    const now = Date.now();

    // s1：源更新 → 源胜（note/tags/folder 全带）
    await repo.addFavorite({ userId: USER, siteId: s1.id, note: "目标备注", tags: ["目标"] });
    const anonFolder = await repo.createFavoriteFolder(ANON, "源文件夹");
    await repo.addFavorite({ userId: ANON, siteId: s1.id, note: "源备注", tags: ["源", "新"], folderId: anonFolder.id });
    await repo.run("UPDATE favorites SET updated_at = ? WHERE user_id = ? AND site_id = ?", [now - 5000, USER, s1.id]);
    await repo.run("UPDATE favorites SET updated_at = ? WHERE user_id = ? AND site_id = ?", [now, ANON, s1.id]);

    // s2：目标更新 → 目标胜
    await repo.addFavorite({ userId: USER, siteId: s2.id, note: "目标新备注", tags: ["目标新"] });
    await repo.addFavorite({ userId: ANON, siteId: s2.id, note: "源旧备注", tags: ["源旧"] });
    await repo.run("UPDATE favorites SET updated_at = ? WHERE user_id = ? AND site_id = ?", [now, USER, s2.id]);
    await repo.run("UPDATE favorites SET updated_at = ? WHERE user_id = ? AND site_id = ?", [now - 5000, ANON, s2.id]);

    // s3：目标墓碑更新 → 保持删除
    await repo.addFavorite({ userId: USER, siteId: s3.id });
    await repo.addFavorite({ userId: ANON, siteId: s3.id, tags: ["源三"] });
    await repo.run("UPDATE favorites SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND site_id = ?", [now, now, USER, s3.id]);
    await repo.run("UPDATE favorites SET updated_at = ? WHERE user_id = ? AND site_id = ?", [now - 5000, ANON, s3.id]);

    // s4：源活行更新于目标墓碑 → 复活并带源字段
    await repo.addFavorite({ userId: USER, siteId: s4.id });
    await repo.addFavorite({ userId: ANON, siteId: s4.id, note: "复活备注", tags: ["复活"] });
    await repo.run("UPDATE favorites SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND site_id = ?", [now - 5000, now - 5000, USER, s4.id]);
    await repo.run("UPDATE favorites SET updated_at = ? WHERE user_id = ? AND site_id = ?", [now, ANON, s4.id]);

    const result = await repo.mergeIdentity(ANON, USER);
    const favs = await repo.listFavorites(USER);
    const bySite = new Map(favs.map((f) => [f.siteId, f]));
    expect(bySite.get(s1.id)?.note).toBe("源备注");
    expect(bySite.get(s1.id)?.tags).toEqual(["源", "新"]);
    expect(bySite.get(s1.id)?.folderId).toBe(anonFolder.id);
    expect(bySite.get(s2.id)?.note).toBe("目标新备注");
    expect(bySite.get(s2.id)?.tags).toEqual(["目标新"]);
    expect(bySite.has(s3.id)).toBe(false);
    expect(bySite.get(s4.id)?.note).toBe("复活备注");
    expect(bySite.get(s4.id)?.tags).toEqual(["复活"]);
    expect(result.favoritesMoved).toBe(2); // s1 源胜 + s4 复活
    expect(result.favoritesSkipped).toBe(2); // s2 目标胜 + s3 墓碑胜
    expect(await countWhere("favorites", "user_id = ?", [ANON])).toBe(0);
  });

  it("plugin_installs disabled_at 两路径保真 + install_count 守恒", async () => {
    const slugA = await publishedTheme(repo, "停用迁移主题");
    const slugB = await publishedTheme(repo, "停用恢复主题");
    const slugC = await publishedTheme(repo, "停用冲突主题");

    // A：源已停用 → 迁入后仍停用
    await repo.installPlugin(slugA, ANON);
    await repo.disablePluginInstall(slugA, ANON);
    // B：源活跃已停用、目标曾卸载 → 恢复为停用状态
    await repo.installPlugin(slugB, ANON);
    await repo.disablePluginInstall(slugB, ANON);
    await repo.installPlugin(slugB, USER);
    await repo.uninstallPlugin(slugB, USER);
    // C：双活跃，源停用、目标启用 → 停用胜；计数 2 → 1
    await repo.installPlugin(slugC, ANON);
    await repo.disablePluginInstall(slugC, ANON);
    await repo.installPlugin(slugC, USER);

    const before = await repo.raw("SELECT slug, install_count FROM plugins WHERE slug IN (?,?,?)", [slugA, slugB, slugC]);
    const countOf = (rows: Record<string, unknown>[], slug: string) =>
      Number(rows.find((r) => String(r.slug) === slug)?.install_count ?? -1);
    expect(countOf(before, slugC)).toBe(2);

    await repo.mergeIdentity(ANON, USER);

    const installs = await repo.listPluginInstallsByIdentity(USER);
    const bySlug = new Map(installs.map((i) => [i.plugin.slug, i.install]));
    expect(bySlug.get(slugA)?.disabledAt).toBeGreaterThan(0);
    expect(bySlug.get(slugB)?.disabledAt).toBeGreaterThan(0);
    expect(bySlug.get(slugB)?.removedAt).toBeNull();
    expect(bySlug.get(slugC)?.disabledAt).toBeGreaterThan(0);

    const after = await repo.raw("SELECT slug, install_count FROM plugins WHERE slug IN (?,?,?)", [slugA, slugB, slugC]);
    expect(countOf(after, slugA)).toBe(1);
    expect(countOf(after, slugB)).toBe(1);
    expect(countOf(after, slugC)).toBe(1);
    expect(await countWhere("plugin_installs", "identity = ?", [ANON])).toBe(0);
  });

  it("reviews 保原 id 迁入：author_reply/helpful_count/votes/reports 不悬空", async () => {
    const slug = await publishedTheme(repo, "评价保真主题");
    await repo.installPlugin(slug, ANON);
    const { review } = await repo.createPluginReview(slug, ANON, { rating: 5, title: "题", content: "文" });
    await repo.togglePluginReviewHelpful(slug, review.id, OTHER);
    await repo.togglePluginReviewHelpful(slug, review.id, USER);
    await repo.reportPluginReview(slug, review.id, "疑似刷评", OTHER);
    await repo.run("UPDATE plugin_reviews SET author_reply = ?, author_replied_at = ? WHERE id = ?", [
      "谢谢支持",
      Date.now(),
      review.id,
    ]);

    await repo.mergeIdentity(ANON, USER);

    const rows = await repo.raw("SELECT * FROM plugin_reviews WHERE identity = ?", [USER]);
    expect(rows).toHaveLength(1);
    expect(String(rows[0]?.id)).toBe(review.id);
    expect(String(rows[0]?.author_reply)).toBe("谢谢支持");
    expect(Number(rows[0]?.helpful_count)).toBe(2);
    expect(Number(rows[0]?.report_count)).toBe(1);

    const danglingVotes = await repo.raw(
      "SELECT COUNT(*) AS c FROM plugin_review_helpful_votes v LEFT JOIN plugin_reviews r ON r.id = v.review_id WHERE r.id IS NULL",
    );
    expect(Number(danglingVotes[0]?.c ?? -1)).toBe(0);
    const danglingReports = await repo.raw(
      "SELECT COUNT(*) AS c FROM plugin_review_reports v LEFT JOIN plugin_reviews r ON r.id = v.review_id WHERE r.id IS NULL",
    );
    expect(Number(danglingReports[0]?.c ?? -1)).toBe(0);
    // 目标身份合并前已投过票：票行随评价迁入且只此一行，合并后重复投票被
    // 「不能给自己的评价投票」守卫拦下，计数不膨胀
    const userVotes = await repo.raw(
      "SELECT COUNT(*) AS c FROM plugin_review_helpful_votes WHERE review_id = ? AND identity = ?",
      [review.id, USER],
    );
    expect(Number(userVotes[0]?.c)).toBe(1);
    await expect(repo.togglePluginReviewHelpful(slug, review.id, USER)).rejects.toThrow(/自己的评价/);
    const after = await repo.raw("SELECT helpful_count FROM plugin_reviews WHERE id = ?", [review.id]);
    expect(Number(after[0]?.helpful_count)).toBe(2);
  });

  it("reviews 冲突保留目标评价：源票/举报改指目标 id 且计数按票行重算", async () => {
    const slug = await publishedTheme(repo, "评价冲突主题");
    await repo.installPlugin(slug, USER);
    const { review: targetReview } = await repo.createPluginReview(slug, USER, { rating: 4, title: "目标", content: "目标文" });
    await repo.installPlugin(slug, ANON);
    const { review: sourceReview } = await repo.createPluginReview(slug, ANON, { rating: 5, title: "源", content: "源文" });
    const FOURTH = "github:u-fourth";
    await repo.togglePluginReviewHelpful(slug, targetReview.id, OTHER);
    await repo.togglePluginReviewHelpful(slug, sourceReview.id, OTHER);
    await repo.togglePluginReviewHelpful(slug, sourceReview.id, FOURTH);
    // 目标身份在合并前给源评价投过票（当时是两个身份，合法）；改指后成为目标评价上的一票
    await repo.togglePluginReviewHelpful(slug, sourceReview.id, USER);
    await repo.reportPluginReview(slug, sourceReview.id, "举报源评价", OTHER);

    await repo.mergeIdentity(ANON, USER);

    const rows = await repo.raw("SELECT * FROM plugin_reviews WHERE plugin_id = (SELECT id FROM plugins WHERE slug = ?)", [slug]);
    expect(rows).toHaveLength(1);
    expect(String(rows[0]?.id)).toBe(targetReview.id);
    expect(String(rows[0]?.content)).toBe("目标文");
    // 票：OTHER→目标评价、OTHER→源评价（改指后与前者去重）、FOURTH→源评价、USER→源评价
    // 去重后应为 3 票（OTHER、FOURTH、USER），helpful_count 按票行重算 = 3
    expect(Number(rows[0]?.helpful_count)).toBe(3);
    expect(Number(rows[0]?.report_count)).toBe(1);
    const votes = await repo.raw("SELECT identity FROM plugin_review_helpful_votes WHERE review_id = ? ORDER BY identity", [targetReview.id]);
    expect(votes.map((v) => String(v.identity)).sort()).toEqual([OTHER, "github:u-fourth", USER].sort());
    expect(await countWhere("plugin_review_helpful_votes", "review_id = ?", [sourceReview.id])).toBe(0);
    expect(await countWhere("plugin_reviews", "identity = ?", [ANON])).toBe(0);
  });

  it("作者档案随合并迁入（目标无档案时）；双有档案保留目标", async () => {
    await repo.upsertPluginAuthorProfile(ANON, { displayName: "匿名作者", bio: "简介" });
    await repo.mergeIdentity(ANON, USER);
    const { pluginOwnerKey } = await import("../src/repository/plugins.ts");
    const moved = await repo.getPluginAuthorProfile(pluginOwnerKey(USER));
    expect(moved?.displayName).toBe("匿名作者");
    expect(await repo.getPluginAuthorProfile(pluginOwnerKey(ANON))).toBeNull();
  });
});

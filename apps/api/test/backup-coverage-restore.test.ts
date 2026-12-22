import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { createBackupEnvelope } from "@navhub/core";
import { JobRunner } from "../src/jobs.ts";

/**
 * P1-5 线B：冷备覆盖扩展与恢复语义（真实路径）。
 *
 * 旧冷备只导 categories+sites 的残缺字段：恢复后分类树变平铺（parentId 丢）、
 * 知名度归零（popularityScore 丢）、关系/合集/插件/白名单系统配置整域缺失。
 * 这组用例造一个含二级分类树+关系+标签别名+合集+插件+系统配置的库，
 * 导出→恢复到空库→逐域比对；再验 replace 语义（污染库覆盖还原 + 留底可回滚）
 * 与密钥信封不进包/不被注入。
 */
describe("P1-5 冷备覆盖扩展与恢复语义", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let backupJson: string;
  let ids: { root: string; child: string; siteA: string; siteB: string };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-test-backup-p15b-"));
    const config = loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] });
    ctx = await createContext(config);
    app = await buildServer(ctx);
    await app.ready();

    const root = await ctx.repo.createCategory({ title: "开发工具", slug: "dev-tools", altLabels: ["devtools"] });
    const child = await ctx.repo.createCategory({ title: "代码托管", slug: "code-hosting", parentId: root.id });
    const siteA = await ctx.repo.createSite({
      title: "GitHub",
      url: "https://github.com",
      description: "代码托管平台",
      categoryId: child.id,
      tags: ["git", "代码托管"],
      facets: { platform: ["web"] },
      workspaces: ["dev"],
    });
    const siteB = await ctx.repo.createSite({
      title: "GitLab",
      url: "https://gitlab.com",
      description: "代码托管替代",
      categoryId: child.id,
      tags: ["git"],
    });
    // 知名度资产（外部证据分）：恢复后必须还在
    await ctx.repo.run("UPDATE sites SET popularity_score = 98.5, popularity_source = 'tranco', popularity_pin = 1, title_en = 'GitHub' WHERE id = ?", [siteA.id]);
    await ctx.repo.setSiteRelations(siteA.id, [
      { targetSiteId: siteB.id, targetTitle: "GitLab", targetUrl: "https://gitlab.com", relationType: "alternative", confidence: 0.9 },
    ]);
    // 标签别名：git 的别名「版本控制」
    const tagRows = await ctx.repo.raw("SELECT id FROM tags WHERE name = 'git'");
    await ctx.repo.run("INSERT INTO tag_aliases (alias, tag_id, created_at) VALUES (?, ?, ?)", ["版本控制", String(tagRows[0].id), Date.now()]);
    const col = await ctx.repo.upsertCollection({ slug: "dev-essentials", title: "开发者必备", kind: "topic" });
    await ctx.repo.addCollectionItem(col.id, siteA.id, "首选", 0);
    await ctx.repo.createPlugin({
      manifest: {
        manifestVersion: 1,
        kind: "site-pack",
        name: "开发站点包",
        description: "测试插件包",
        version: "1.2.0",
        author: "测试作者",
        payload: { sites: [] },
      } as any,
      slug: "dev-site-pack",
      source: "import",
      status: "published",
      ownerIdentity: "user-owner-1",
    });
    await ctx.repo.setSystemState("crawl.moderation.policy.v1", { enabled: true, mode: "shadow" });
    await ctx.repo.setSystemState("ai.llm.config.v1", { apiKeyEnc: "SECRET-ENVELOPE" });

    ids = { root: root.id, child: child.id, siteA: siteA.id, siteB: siteB.id };
    const res = await app.inject({ method: "GET", url: "/api/export/backup.json" });
    expect(res.statusCode).toBe(200);
    backupJson = res.body;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (ctx) await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("导出包携带层级/知名度/关系/合集/插件/白名单配置，且不含密钥信封", () => {
    // 合并口径（线A 信封 + 线B 覆盖面）：导出为 v2 信封，域数据在 payload 内，
    // 明文头 counts 随域记账；断言意图不变，只随新包形改读法
    const envelope = JSON.parse(backupJson);
    expect(envelope.schemaVersion).toBe(2);
    expect(envelope.counts.relations).toBeGreaterThanOrEqual(1);
    expect(envelope.counts.plugins).toBeGreaterThanOrEqual(1);
    const backup = envelope.payload;
    const childCat = backup.categories.find((c: any) => c.id === ids.child);
    expect(childCat.parentId).toBe(ids.root);
    const siteA = backup.sites.find((s: any) => s.url === "https://github.com");
    expect(siteA.popularityScore).toBe(98.5);
    expect(siteA.subCategoryId ?? null).toBeNull();
    expect(backup.relations?.length).toBeGreaterThanOrEqual(1);
    expect(backup.collections?.some((c: any) => c.slug === "dev-essentials")).toBe(true);
    expect(backup.plugins?.some((p: any) => p.slug === "dev-site-pack")).toBe(true);
    const states = backup.systemStates ?? [];
    expect(states.some((s: any) => s.key === "crawl.moderation.policy.v1")).toBe(true);
    expect(states.some((s: any) => s.key === "ai.llm.config.v1")).toBe(false);
    expect(backupJson).not.toContain("SECRET-ENVELOPE");
    expect(backupJson).not.toContain("user-owner-1");
  });

  it("恢复到空库：分类树层级/知名度/关系/合集/插件/配置逐域一致", async () => {
    const dir2 = mkdtempSync(join(tmpdir(), "navhub-test-backup-p15b-restore-"));
    const ctx2 = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir2, "api.db"), corsOrigins: ["*"] }));
    const app2 = await buildServer(ctx2);
    await app2.ready();
    try {
      const res = await app2.inject({
        method: "POST",
        url: "/api/backup/restore?dryRun=false",
        payload: backupJson,
        headers: { "content-type": "application/json" },
      });
      expect(res.statusCode).toBe(200);
      const cats = await ctx2.repo.listCategories();
      const child = cats.find((c) => c.title === "代码托管");
      const root = cats.find((c) => c.title === "开发工具");
      expect(child?.parentId).toBe(root?.id);
      const sites = await ctx2.repo.listAllSites();
      const a = sites.find((s) => s.url === "https://github.com");
      expect(a?.popularityScore).toBe(98.5);
      expect(a?.popularityPin).toBe(true);
      const rels = await ctx2.repo.raw("SELECT * FROM site_relations");
      expect(rels.length).toBeGreaterThanOrEqual(1);
      expect(String(rels[0].target_url)).toBe("https://gitlab.com");
      const cols = await ctx2.repo.listCollections(false);
      expect(cols.some((c) => c.slug === "dev-essentials")).toBe(true);
      const items = await ctx2.repo.raw("SELECT * FROM collection_items");
      expect(items.length).toBe(1);
      const plugin = await ctx2.repo.getPluginBySlug("dev-site-pack");
      expect(plugin).toBeTruthy();
      // 上架口径不降：恢复回来的已发布插件降为 pending 待复检，owner 降级展示串
      expect(plugin?.status).toBe("pending");
      expect(plugin?.ownerIdentity ?? null).toBeNull();
      const policy = await ctx2.repo.getSystemState("crawl.moderation.policy.v1");
      expect(policy).toMatchObject({ enabled: true });
      const secret = await ctx2.repo.getSystemState("ai.llm.config.v1");
      expect(secret).toBeNull();
      const aliases = await ctx2.repo.raw("SELECT alias FROM tag_aliases");
      expect(aliases.map((r) => String(r.alias))).toContain("版本控制");
    } finally {
      await app2.close();
      await ctx2.close();
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  it("异步恢复：站点全在但关系被删时不短路，入队重建扩展域", async () => {
    // nothingToDo 探针的可证伪守卫：分类/站点计划为空时，若只数包内域条目
    // 会空跑建任务、若只看站点计划会误报无事可做；真实工作量探针须判出
    // 「关系缺失」并入队，任务执行后关系回来。
    await ctx.repo.run("DELETE FROM site_relations");
    const staging = mkdtempSync(join(tmpdir(), "navhub-test-backup-p15b-staging-"));
    process.env.NAVHUB_RESTORE_STAGING_DIR = staging;
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/backup/restore/async",
        payload: backupJson,
        headers: { "content-type": "application/json" },
      });
      expect(res.statusCode).toBe(202);
      expect(res.json().jobId).toBeTruthy();
      await new JobRunner(ctx, { enableCron: false }).tick();
      const rels = await ctx.repo.raw("SELECT * FROM site_relations");
      expect(rels.length).toBeGreaterThanOrEqual(1);
      expect(String(rels[0].target_url)).toBe("https://gitlab.com");
    } finally {
      delete process.env.NAVHUB_RESTORE_STAGING_DIR;
      rmSync(staging, { recursive: true, force: true });
    }
  });

  it("replace 模式：污染库被覆盖还原且留底可回滚", async () => {
    // 污染：改标题、删关系、加垃圾站
    await ctx.repo.run("UPDATE sites SET title = '被污染的标题', popularity_score = 0 WHERE id = ?", [ids.siteA]);
    await ctx.repo.run("DELETE FROM site_relations");
    await ctx.repo.createSite({ title: "垃圾站", url: "https://junk.example.com", categoryId: ids.root, tags: [] });

    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=false&mode=replace",
      payload: backupJson,
      headers: { "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.mode).toBe("replace");
    expect(body.preRestoreSnapshotPath).toBeTruthy();
    expect(existsSync(body.preRestoreSnapshotPath)).toBe(true);

    const sites = await ctx.repo.listAllSites();
    expect(sites.some((s) => s.url === "https://junk.example.com")).toBe(false);
    const a = sites.find((s) => s.url === "https://github.com");
    expect(a?.title).toBe("GitHub");
    expect(a?.popularityScore).toBe(98.5);
    // replace 保 id：用户收藏等按 site_id 的引用不失效
    expect(a?.id).toBe(ids.siteA);
    const rels = await ctx.repo.raw("SELECT * FROM site_relations");
    expect(rels.length).toBeGreaterThanOrEqual(1);

    // 回滚：用留底再 replace 一次，应回到污染状态（证明留底是真备份）
    const { readFileSync } = await import("node:fs");
    const snapshot = readFileSync(body.preRestoreSnapshotPath, "utf8");
    const back = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=false&mode=replace",
      payload: snapshot,
      headers: { "content-type": "application/json" },
    });
    expect(back.statusCode).toBe(200);
    const sites2 = await ctx.repo.listAllSites();
    expect(sites2.some((s) => s.url === "https://junk.example.com")).toBe(true);
  });

  it("伪造包注入密钥键被拒绝恢复（白名单双侧过滤）", async () => {
    const envelope = JSON.parse(backupJson);
    const payload = envelope.payload;
    payload.systemStates = [...(payload.systemStates ?? []), { key: "ai.llm.config.v1", value: { apiKeyEnc: "FORGED" } }];
    // 信封哈希只防损坏不防伪造（能改载荷的人也能重算哈希）：按攻击者
    // 口径重打信封（哈希/counts 自洽）后，恢复侧白名单过滤仍须挡住密钥键
    const forgedJson = await createBackupEnvelope(payload);
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=false",
      payload: forgedJson,
      headers: { "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(200);
    const secret = await ctx.repo.getSystemState("ai.llm.config.v1");
    expect(JSON.stringify(secret)).not.toContain("FORGED");
  });

  it("旧 v1.0 包仍可恢复（兼容）", async () => {
    const legacy = JSON.stringify({
      version: "1.0",
      generator: "58q8 2026 Sovereign Backup Engine",
      exportedAt: Date.now(),
      categories: [{ id: "legacy-cat", title: "旧包类目", slug: "legacy-cat", sort: 0 }],
      sites: [{ id: "legacy-site", title: "旧包站", url: "https://legacy.example.com", categoryId: "legacy-cat", tags: [], enabled: true }],
      stats: { categoryCount: 1, siteCount: 1 },
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=false",
      payload: legacy,
      headers: { "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(200);
    const sites = await ctx.repo.listAllSites();
    expect(sites.some((s) => s.url === "https://legacy.example.com")).toBe(true);
  });
});

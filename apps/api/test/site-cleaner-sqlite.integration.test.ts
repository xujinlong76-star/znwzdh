/**
 * 站点脏数据清洗 + 512 维 SQLite/sqlite-vec 内存库集成测试。
 *
 * 使用仓库真实 `SqliteVecStore` (`sites_vec`, 512 维) + `better-sqlite3` `:memory:` + `sqlite-vec`，
 * 零临时文件，100% 确定性验证：
 *   1. stripTitleRepetition 标题自复述剥离（中英文分隔符、C++/Node.js 正则转义、短文保护、HTML 清洗）
 *   2. cleanSiteRecord 脏数据拦截（HTTP 403/Cloudflare 反爬、404/502 死链、非 active 站点与哈希去重）
 *   3. SqliteVecStore + embeddings 批量写入、幂等覆盖（无重复行）与 403 脏数据隔离同步清旧向量
 *   4. Top 5 混合平替检索（自排除、403/hidden/低相似度过滤、0.80/0.12/0.08 混合重排、403 闭环移出、无向量同分类热度兜底）
 */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteVecStore, hashSiteId, vectorToBlob } from "@navhub/store";
import {
  SITE_VECTOR_DIM,
  cleanSiteRecord,
  findTopHybridAlternatives,
  stripTitleRepetition,
  type RawSiteRecord,
} from "../src/site-cleaner.ts";

interface SeedSiteInput {
  id: string;
  title: string;
  url?: string;
  description?: string | null;
  category_id?: string;
  popularity_score?: number;
  status?: string;
  health_ok?: number | null;
  http_status?: number | null;
  health_error?: string | null;
  deleted_at?: number | null;
}

async function createTestSqliteDb(): Promise<{ db: Database.Database; vecStore: SqliteVecStore }> {
  const BetterSqlite3 = (await import("better-sqlite3")).default;
  const sqliteVec = await import("sqlite-vec");
  const db = new BetterSqlite3(":memory:");
  sqliteVec.load(db as never);

  db.exec(`
    CREATE TABLE sites (
      id TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      category_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      popularity_score REAL NOT NULL DEFAULT 0,
      health_ok INTEGER,
      http_status INTEGER,
      health_error TEXT,
      deleted_at INTEGER
    );

    CREATE TABLE embeddings (
      site_id TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      dim INTEGER NOT NULL,
      vector BLOB NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  const vecStore = new SqliteVecStore({ db: db as never, dim: SITE_VECTOR_DIM });
  vecStore.init();
  return { db, vecStore };
}

function seedSite(db: Database.Database, input: SeedSiteInput): void {
  db.prepare(`
    INSERT INTO sites (
      id, url, title, description, category_id, status,
      popularity_score, health_ok, http_status, health_error, deleted_at
    ) VALUES (
      @id, @url, @title, @description, @category_id, @status,
      @popularity_score, @health_ok, @http_status, @health_error, @deleted_at
    )
  `).run({
    id: input.id,
    url: input.url ?? `https://example.com/${input.id}`,
    title: input.title,
    description: input.description ?? `${input.title} 工具简介`,
    category_id: input.category_id ?? "ai-agent",
    status: input.status ?? "active",
    popularity_score: input.popularity_score ?? 0.5,
    health_ok: input.health_ok ?? 1,
    http_status: input.http_status ?? 200,
    health_error: input.health_error ?? null,
    deleted_at: input.deleted_at ?? null,
  });
}

function makeAnchorVector(): Float32Array {
  const vec = new Float32Array(SITE_VECTOR_DIM);
  vec[0] = 1;
  return vec;
}

function makeVectorWithSimilarity(similarity: number, orthoAxis: number): Float32Array {
  const clamped = Math.max(-1, Math.min(1, similarity));
  const vec = new Float32Array(SITE_VECTOR_DIM);
  vec[0] = clamped;
  vec[orthoAxis] = Math.sqrt(Math.max(0, 1 - clamped * clamped));
  return vec;
}

async function commitSiteBatch(
  db: Database.Database,
  vecStore: SqliteVecStore,
  items: Array<{
    id: string;
    cleanDescription: string;
    healthStatus: "ok" | "anti_crawl_403" | "dead";
    vector: Float32Array | null;
  }>,
): Promise<void> {
  const updateSite = db.prepare(`
    UPDATE sites
    SET description = ?,
        health_ok = ?,
        http_status = ?,
        health_error = ?
    WHERE id = ?
  `);
  const upsertEmb = db.prepare(`
    INSERT INTO embeddings (site_id, model, dim, vector, updated_at)
    VALUES (?, 'Xenova/bge-small-zh-v1.5', ?, ?, ?)
    ON CONFLICT(site_id) DO UPDATE SET dim = excluded.dim, vector = excluded.vector, updated_at = excluded.updated_at
  `);
  const delEmb = db.prepare(`DELETE FROM embeddings WHERE site_id = ?`);

  const toUpsert: Array<{ key: number; siteId: string; vector: Float32Array }> = [];
  const toRemove: string[] = [];

  for (const item of items) {
    const isOk = item.healthStatus === "ok";
    const httpStatus = item.healthStatus === "anti_crawl_403" ? 403 : item.healthStatus === "dead" ? 404 : 200;
    updateSite.run(item.cleanDescription, isOk ? 1 : 0, httpStatus, isOk ? null : item.healthStatus, item.id);

    if (item.vector && isOk) {
      upsertEmb.run(item.id, SITE_VECTOR_DIM, vectorToBlob(item.vector), Date.now());
      toUpsert.push({ key: hashSiteId(item.id), siteId: item.id, vector: item.vector });
    } else {
      delEmb.run(item.id);
      toRemove.push(item.id);
    }
  }

  if (toUpsert.length > 0) await vecStore.upsert(toUpsert);
  if (toRemove.length > 0) await vecStore.remove(toRemove);
}

function buildRawSite(overrides: Partial<RawSiteRecord> = {}): RawSiteRecord {
  return {
    id: "site-1",
    title: "OpenHands",
    url: "https://github.com/All-Hands-AI/OpenHands",
    description: "开源自主 AI 软件工程智能体",
    categoryId: "ai-agent",
    categoryName: "AI 智能体",
    tags: ["开源", "Agent"],
    status: "active",
    healthStatus: "ok",
    embeddingHash: null,
    ...overrides,
  };
}

describe("stripTitleRepetition (标题自复述剥离)", () => {
  it("能剥离中英文站点名与常见分隔符前缀", () => {
    expect(stripTitleRepetition("AdBuddy", "AdBuddy 腾讯营销智能投放助手")).toBe("腾讯营销智能投放助手");
    expect(stripTitleRepetition("CC Switch", "CC Switch：跨平台桌面配置切换助手")).toBe("跨平台桌面配置切换助手");
    expect(stripTitleRepetition("OpenHands", "openhands - 开源 AI 编程代理框架")).toBe("开源 AI 编程代理框架");
    expect(stripTitleRepetition("DeepSeek", "DeepSeek｜国产高性价比大模型")).toBe("国产高性价比大模型");
  });

  it("能安全转义站点名中的正则特殊字符（C++ / Node.js）", () => {
    expect(stripTitleRepetition("C++ Builder", "C++ Builder - 跨平台原生应用 IDE")).toBe("跨平台原生应用 IDE");
    expect(stripTitleRepetition("Node.js", "Node.js: 基于 V8 的服务端运行时")).toBe("基于 V8 的服务端运行时");
  });

  it("剥离后剩余内容过短（<4 字）时保留原文避免信息丢失", () => {
    expect(stripTitleRepetition("Tabbit", "Tabbit 工具")).toBe("Tabbit 工具");
  });

  it("同步清理 HTML 标签与多余空白", () => {
    expect(stripTitleRepetition("AutoGen", "  <b>AutoGen</b> —   微软多智能体   编排框架  ")).toBe(
      "微软多智能体 编排框架",
    );
  });

  it("剥离孤立系动词「是 / 为」同时保留介词结构「为…提供…」", () => {
    expect(stripTitleRepetition("vegeta", "vegeta 是 Go 编写的 HTTP 压测工具与库")).toBe("Go 编写的 HTTP 压测工具与库");
    expect(stripTitleRepetition("Reactive Resume", "Reactive Resume 为开源简历制作工具")).toBe("开源简历制作工具");
    expect(
      stripTitleRepetition("Web Access", "Web Access 为本机 AI 智能体提供联网能力的技能"),
    ).toBe("为本机 AI 智能体提供联网能力的技能");
  });
});

describe("cleanSiteRecord (脏数据拦截与增量哈希)", () => {
  it("命中 403 / Cloudflare 反爬文案时触发隔离并清空描述与向量输入", () => {
    const dirtySamples = [
      "疑似反爬 · HTTP 403",
      "403 Forbidden - nginx",
      "Just a moment... Enable JavaScript and cookies to continue",
      "Attention Required! | Cloudflare",
    ];

    for (const description of dirtySamples) {
      const result = cleanSiteRecord(buildRawSite({ id: "namecheap", title: "Namecheap", description }));
      expect(result.quarantined).toBe(true);
      expect(result.healthStatus).toBe("anti_crawl_403");
      expect(result.cleanDescription).toBe("");
      expect(result.embeddingInput).toBeNull();
      expect(result.contentHash).toBeNull();
      expect(result.healthChanged).toBe(true);
    }
  });

  it("命中 HTTP 404 / 502 / 站点关闭文案时标记为 dead 并隔离", () => {
    const result = cleanSiteRecord(buildRawSite({ description: "HTTP 502 Bad Gateway - 源站无响应" }));
    expect(result.quarantined).toBe(true);
    expect(result.healthStatus).toBe("dead");
    expect(result.cleanDescription).toBe("");
    expect(result.embeddingInput).toBeNull();
  });

  it("非 active 状态站点不生成向量输入，但保留正常清洗后的描述", () => {
    const result = cleanSiteRecord(
      buildRawSite({
        title: "DraftTool",
        description: "DraftTool：待审核的效率工具集合",
        status: "pending",
      }),
    );
    expect(result.quarantined).toBe(true);
    expect(result.cleanDescription).toBe("待审核的效率工具集合");
    expect(result.embeddingInput).toBeNull();
    expect(result.contentHash).toBeNull();
  });

  it("正常站点剥离标题前缀后构造标准化 Embedding 文本与稳定 32 位哈希", () => {
    const resA = cleanSiteRecord(buildRawSite({ title: "AdBuddy", description: "AdBuddy 腾讯营销智能投放助手" }));
    const resB = cleanSiteRecord(buildRawSite({ title: "AdBuddy", description: "腾讯营销智能投放助手" }));

    expect(resA.quarantined).toBe(false);
    expect(resA.descriptionChanged).toBe(true);
    expect(resA.cleanDescription).toBe("腾讯营销智能投放助手");
    expect(resA.embeddingInput).toBe("AI 智能体 | AdBuddy | 开源, Agent | 腾讯营销智能投放助手");
    expect(resA.contentHash).toMatch(/^[a-f0-9]{32}$/);
    expect(resA.contentHash).toBe(resB.contentHash);
  });
});

describe("512 维 SQLite + SqliteVecStore 内存库集成测试", () => {
  let db: Database.Database;
  let vecStore: SqliteVecStore;

  beforeEach(async () => {
    const ctx = await createTestSqliteDb();
    db = ctx.db;
    vecStore = ctx.vecStore;
  });

  afterEach(() => {
    db.close();
  });

  it("批量写入 512 维向量并支持幂等覆盖更新，sites_vec 无重复行", async () => {
    seedSite(db, { id: "adbuddy", title: "AdBuddy", description: "AdBuddy 腾讯营销智能投放助手" });
    const cleaned = cleanSiteRecord({
      id: "adbuddy",
      title: "AdBuddy",
      url: "https://example.com/adbuddy",
      description: "AdBuddy 腾讯营销智能投放助手",
      categoryId: "ai-agent",
    });

    await commitSiteBatch(db, vecStore, [
      { id: cleaned.id, cleanDescription: cleaned.cleanDescription, healthStatus: cleaned.healthStatus, vector: makeAnchorVector() },
    ]);

    // 二次幂等覆盖
    await commitSiteBatch(db, vecStore, [
      {
        id: cleaned.id,
        cleanDescription: "腾讯营销智能投放助手（已更新）",
        healthStatus: "ok",
        vector: makeVectorWithSimilarity(0.9, 1),
      },
    ]);

    const siteRow = db.prepare(`SELECT description, health_ok FROM sites WHERE id = 'adbuddy'`).get() as {
      description: string;
      health_ok: number;
    };
    const vecCount = db.prepare(`SELECT COUNT(*) AS cnt FROM sites_vec WHERE site_id = 'adbuddy'`).get() as {
      cnt: number;
    };
    const embCount = db.prepare(`SELECT COUNT(*) AS cnt FROM embeddings WHERE site_id = 'adbuddy'`).get() as {
      cnt: number;
    };

    expect(siteRow).toEqual({ description: "腾讯营销智能投放助手（已更新）", health_ok: 1 });
    expect(vecCount.cnt).toBe(1);
    expect(embCount.cnt).toBe(1);
  });

  it("站点沦为 HTTP 403 脏数据时，隔离状态并同步清除 sites_vec 与 embeddings 旧向量", async () => {
    seedSite(db, {
      id: "namecheap",
      title: "Namecheap",
      description: "高性价比海外域名注册与 SSL 证书服务商",
      category_id: "cloud-ops",
    });

    await commitSiteBatch(db, vecStore, [
      {
        id: "namecheap",
        cleanDescription: "高性价比海外域名注册与 SSL 证书服务商",
        healthStatus: "ok",
        vector: makeAnchorVector(),
      },
    ]);
    expect((db.prepare(`SELECT COUNT(*) AS cnt FROM sites_vec WHERE site_id = 'namecheap'`).get() as { cnt: number }).cnt).toBe(1);

    // 模拟爬虫覆写 403 脏描述
    db.prepare(`UPDATE sites SET description = ? WHERE id = 'namecheap'`).run("疑似反爬 · HTTP 403");
    const dirtyRow = db.prepare(`SELECT id, title, url, description, category_id, status FROM sites WHERE id = 'namecheap'`).get() as {
      id: string;
      title: string;
      url: string;
      description: string;
      category_id: string;
      status: string;
    };

    const cleaned = cleanSiteRecord({
      id: dirtyRow.id,
      title: dirtyRow.title,
      url: dirtyRow.url,
      description: dirtyRow.description,
      categoryId: dirtyRow.category_id,
      status: dirtyRow.status,
    });
    expect(cleaned.quarantined).toBe(true);
    expect(cleaned.healthStatus).toBe("anti_crawl_403");

    await commitSiteBatch(db, vecStore, [
      { id: cleaned.id, cleanDescription: cleaned.cleanDescription, healthStatus: cleaned.healthStatus, vector: null },
    ]);

    const afterSite = db.prepare(`SELECT description, health_ok, http_status, health_error FROM sites WHERE id = 'namecheap'`).get();
    const afterVec = db.prepare(`SELECT COUNT(*) AS cnt FROM sites_vec WHERE site_id = 'namecheap'`).get() as { cnt: number };
    const afterEmb = db.prepare(`SELECT COUNT(*) AS cnt FROM embeddings WHERE site_id = 'namecheap'`).get() as { cnt: number };

    expect(afterSite).toEqual({
      description: "",
      health_ok: 0,
      http_status: 403,
      health_error: "anti_crawl_403",
    });
    expect(afterVec.cnt).toBe(0);
    expect(afterEmb.cnt).toBe(0);
  });

  it("Top 5 平替检索：自排除、过滤 403/hidden/低相似度，并按 0.80/0.12/0.08 混合重排", async () => {
    seedSite(db, { id: "openhands", title: "OpenHands", category_id: "ai-agent", popularity_score: 0.9 });

    const candidates = [
      // #1: 0.88*0.80 + 0.12 + 0.90*0.08 = 0.896
      { id: "autogen", title: "AutoGen", cat: "ai-agent", sim: 0.88, pop: 0.9, axis: 1 },
      // #2: 0.80*0.80 + 0.12 + 0.90*0.08 = 0.832
      { id: "chatdev", title: "ChatDev", cat: "ai-agent", sim: 0.8, pop: 0.9, axis: 2 },
      // #4: 跨分类 0.86*0.80 + 0 + 0.10*0.08 = 0.696
      { id: "cross-cat-tool", title: "CrossCat", cat: "dev-tools", sim: 0.86, pop: 0.1, axis: 3 },
      // #3: 同分类 0.70*0.80 + 0.12 + 0.50*0.08 = 0.720（验证混合重排压过跨分类高相似度）
      { id: "aider", title: "Aider", cat: "ai-agent", sim: 0.7, pop: 0.5, axis: 4 },
      // #5: 0.60*0.80 + 0.12 + 0.50*0.08 = 0.640
      { id: "crewai", title: "CrewAI", cat: "ai-agent", sim: 0.6, pop: 0.5, axis: 5 },
      // #6: 被 LIMIT 5 截断
      { id: "sixth-item", title: "SixthAgent", cat: "ai-agent", sim: 0.52, pop: 0.2, axis: 6 },
    ];

    for (const c of candidates) {
      seedSite(db, { id: c.id, title: c.title, category_id: c.cat, popularity_score: c.pop });
    }

    // 干扰项 1：高相似度但 403 状态（强行写入向量以验证查询层也守门）
    seedSite(db, { id: "dirty-403", title: "DirtySite", category_id: "ai-agent", health_ok: 0, http_status: 403, health_error: "anti_crawl_403" });
    // 干扰项 2：已下线 hidden
    seedSite(db, { id: "hidden-site", title: "HiddenSite", category_id: "ai-agent", status: "hidden" });
    // 干扰项 3：低于 0.45 相似度阈值
    seedSite(db, { id: "unrelated", title: "Unrelated", category_id: "ai-agent" });

    await commitSiteBatch(db, vecStore, [
      { id: "openhands", cleanDescription: "自主编程智能体", healthStatus: "ok", vector: makeAnchorVector() },
      ...candidates.map((c) => ({
        id: c.id,
        cleanDescription: `${c.title} 简介`,
        healthStatus: "ok" as const,
        vector: makeVectorWithSimilarity(c.sim, c.axis),
      })),
      { id: "hidden-site", cleanDescription: "隐藏站点", healthStatus: "ok", vector: makeVectorWithSimilarity(0.98, 21) },
      { id: "unrelated", cleanDescription: "不相关站点", healthStatus: "ok", vector: makeVectorWithSimilarity(0.3, 22) },
    ]);
    // 故意残留一条 dirty-403 的历史向量，验证检索层双保险拦截
    await vecStore.upsert([{ key: hashSiteId("dirty-403"), siteId: "dirty-403", vector: makeVectorWithSimilarity(0.99, 20) }]);

    const res = await findTopHybridAlternatives({ db, vecStore, siteId: "openhands", limit: 5 });
    expect(res).not.toBeNull();
    expect(res?.strategy).toBe("vector_hybrid");
    expect(res?.alternatives).toHaveLength(5);
    expect(res?.alternatives.map((a) => a.id)).toEqual([
      "autogen",
      "chatdev",
      "aider",
      "cross-cat-tool",
      "crewai",
    ]);

    const ids = new Set(res?.alternatives.map((a) => a.id));
    expect(ids.has("openhands")).toBe(false);
    expect(ids.has("dirty-403")).toBe(false);
    expect(ids.has("hidden-site")).toBe(false);
    expect(ids.has("unrelated")).toBe(false);
    expect(ids.has("sixth-item")).toBe(false);
  });

  it("端到端闭环：已入选平替的站点沦为 403 后经清洗即刻移出推荐列表", async () => {
    seedSite(db, { id: "target", title: "TargetAI", category_id: "ai-agent" });
    seedSite(db, { id: "good-alt", title: "GoodAlt", category_id: "ai-agent" });
    seedSite(db, { id: "soon-403", title: "Soon403", category_id: "ai-agent" });

    await commitSiteBatch(db, vecStore, [
      { id: "target", cleanDescription: "目标", healthStatus: "ok", vector: makeAnchorVector() },
      { id: "soon-403", cleanDescription: "高相似站点", healthStatus: "ok", vector: makeVectorWithSimilarity(0.95, 1) },
      { id: "good-alt", cleanDescription: "稳定站点", healthStatus: "ok", vector: makeVectorWithSimilarity(0.85, 2) },
    ]);

    const before = await findTopHybridAlternatives({ db, vecStore, siteId: "target", limit: 5 });
    expect(before?.alternatives[0]?.id).toBe("soon-403");

    // 变为 403 脏文案并走清洗提交
    const cleaned = cleanSiteRecord({
      id: "soon-403",
      title: "Soon403",
      url: "https://example.com/soon-403",
      description: "疑似反爬 · HTTP 403",
      categoryId: "ai-agent",
    });
    await commitSiteBatch(db, vecStore, [
      { id: cleaned.id, cleanDescription: cleaned.cleanDescription, healthStatus: cleaned.healthStatus, vector: null },
    ]);

    const after = await findTopHybridAlternatives({ db, vecStore, siteId: "target", limit: 5 });
    expect(after?.alternatives.map((a) => a.id)).toEqual(["good-alt"]);
  });

  it("目标站点无向量时自动降级为同分类热度兜底推荐，且排除 403 与跨分类站点", async () => {
    seedSite(db, { id: "new-site", title: "BrandNewAI", category_id: "ai-agent", popularity_score: 0.1 });
    seedSite(db, { id: "hot-1", title: "HotAgent1", category_id: "ai-agent", popularity_score: 0.95 });
    seedSite(db, { id: "hot-2", title: "HotAgent2", category_id: "ai-agent", popularity_score: 0.72 });
    seedSite(db, { id: "broken", title: "Broken", category_id: "ai-agent", popularity_score: 0.99, health_ok: 0, http_status: 403 });
    seedSite(db, { id: "other-cat", title: "OtherCat", category_id: "design", popularity_score: 0.99 });

    const res = await findTopHybridAlternatives({ db, vecStore, siteId: "new-site", limit: 5 });
    expect(res?.strategy).toBe("category_fallback");
    expect(res?.alternatives.map((a) => a.id)).toEqual(["hot-1", "hot-2"]);
    expect(res?.alternatives.every((a) => a.similarityScore === null)).toBe(true);
  });

  it("查询不存在的站点 ID 返回 null", async () => {
    const res = await findTopHybridAlternatives({ db, vecStore, siteId: "non-existent-id", limit: 5 });
    expect(res).toBeNull();
  });
});

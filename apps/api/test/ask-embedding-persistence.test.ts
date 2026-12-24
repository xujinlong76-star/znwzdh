/**
 * 问问我的收藏：收藏向量持久化（P1-1 线A 1b）。
 *
 * 锁的是「冷实例不重复编码」的口径：
 *  - 首次 ask 编码收藏文本并落库 favorite_ask_embeddings；
 *  - 冷实例（全新编码器、空 LRU）第二次 ask 语料编码计数为 0，
 *    语义召回照常命中（向量来自持久层）；
 *  - 改一条收藏备注后，只有那一条重编码；
 *  - 注销删用户数据时向量行随删（data-inventory 登记）；
 *  - 回填任务把缺失/过期向量补齐，补齐后编码计数归零。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { retrieveAskCandidates, type AskEmbedder } from "../src/ask-retrieval.ts";
import { handleFavoriteAskBackfill } from "../src/jobs/tasks/favorite-ask-backfill.task.ts";

let dir: string;
let ctx: AppContext;
const USER = "persist-user";
let pptSiteId = "";
let movieSiteId = "";

/**
 * 确定性替身编码器：按关键词命中生成向量（维度 4），
 * 记录每次真正编码的文本，计数只认语料文本（问题文本单独记）。
 */
function stubEmbedder() {
  const encoded: string[] = [];
  const vec = (text: string): Float32Array => {
    const t = text.toLowerCase();
    const v = new Float32Array([
      t.includes("ppt") || t.includes("演示") || t.includes("汇报") ? 1 : 0,
      t.includes("电影") || t.includes("短剧") ? 1 : 0,
      t.includes("笔记") ? 1 : 0,
      t.includes("模板") ? 0.5 : 0,
    ]);
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm) as Float32Array;
  };
  const embed: AskEmbedder & { encoded: string[] } = {
    model: "stub-embed-v1",
    dim: 4,
    encoded,
    async encode(text: string) {
      encoded.push(text);
      return vec(text);
    },
    async encodeBatch(texts: string[]) {
      encoded.push(...texts);
      return texts.map(vec);
    },
  };
  return embed;
}

const QUESTION = "做汇报演示用什么";
const corpusEncodes = (e: ReturnType<typeof stubEmbedder>) =>
  e.encoded.filter((t) => t !== QUESTION).length;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-ask-persist-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  const office = await ctx.repo.createCategory({ title: "效率办公", slug: "office" });
  const ppt = await ctx.repo.createSite({
    url: "https://ppt.example.com",
    title: "PPT 大师在线制作",
    description: "在线做 PPT 的演示文稿工具",
    categoryId: office.id,
    tags: ["PPT"],
  });
  pptSiteId = ppt.id;
  const movie = await ctx.repo.createSite({
    url: "https://movie.example.com",
    title: "免费电影站",
    description: "免费在线看电影",
    categoryId: office.id,
    tags: ["电影"],
  });
  movieSiteId = movie.id;
  const notes = await ctx.repo.createSite({
    url: "https://notes.example.com",
    title: "在线笔记工具",
    description: "随时记笔记",
    categoryId: office.id,
    tags: ["笔记"],
  });
  await ctx.repo.addFavorite({ userId: USER, siteId: pptSiteId, note: "汇报必备", tags: ["PPT"] });
  await ctx.repo.addFavorite({ userId: USER, siteId: movieSiteId, note: null, tags: ["电影"] });
  await ctx.repo.addFavorite({ userId: USER, siteId: notes.id, note: null, tags: ["笔记"] });
});

afterAll(async () => {
  await (ctx as { close?: () => Promise<void> }).close?.().catch(() => {});
  rmSync(dir, { recursive: true, force: true });
});

describe("收藏向量持久化", () => {
  it("首次 ask 编码并落库；冷实例第二次 ask 语料编码计数为 0 且语义照常命中", async () => {
    const first = stubEmbedder();
    const r1 = await retrieveAskCandidates(ctx, USER, QUESTION, { embed: first });
    expect(corpusEncodes(first)).toBe(3);
    expect(r1.semanticAvailable).toBe(true);
    expect(r1.candidates.some((c) => c.siteId === pptSiteId)).toBe(true);

    const rows = await ctx.repo.raw(
      "SELECT site_id AS siteId, model, dim, text_hash AS textHash FROM favorite_ask_embeddings WHERE user_id = ?",
      [USER],
    );
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.model === "stub-embed-v1" && r.dim === 4 && String(r.textHash).length === 64)).toBe(true);

    // 冷实例：全新编码器（无进程内缓存），同库——语料不应再编码
    const cold = stubEmbedder();
    const r2 = await retrieveAskCandidates(ctx, USER, QUESTION, { embed: cold });
    expect(corpusEncodes(cold)).toBe(0);
    expect(r2.semanticAvailable).toBe(true);
    expect(r2.candidates.some((c) => c.siteId === pptSiteId)).toBe(true);
  });

  it("改一条收藏备注后只有那一条重编码", async () => {
    await ctx.repo.run("UPDATE favorites SET note = ? WHERE user_id = ? AND site_id = ?", [
      "周末看短剧",
      USER,
      movieSiteId,
    ]);
    const embed = stubEmbedder();
    await retrieveAskCandidates(ctx, USER, QUESTION, { embed });
    expect(corpusEncodes(embed)).toBe(1);
    expect(embed.encoded.some((t) => t.includes("周末看短剧"))).toBe(true);
  });

  it("回填任务补齐缺失向量，补齐后编码计数归零", async () => {
    await ctx.repo.run("DELETE FROM favorite_ask_embeddings WHERE user_id = ?", [USER]);
    const embed = stubEmbedder();
    (ctx as { embedding: unknown }).embedding = embed;
    await handleFavoriteAskBackfill(ctx, { userId: USER });
    const rows = await ctx.repo.raw(
      "SELECT COUNT(*) AS n FROM favorite_ask_embeddings WHERE user_id = ?",
      [USER],
    );
    expect(Number(rows[0]?.n)).toBe(3);
    const after = stubEmbedder();
    await retrieveAskCandidates(ctx, USER, QUESTION, { embed: after });
    expect(corpusEncodes(after)).toBe(0);
  });

  it("注销删用户数据时向量行随删", async () => {
    await ctx.repo.deleteUserData(USER);
    const rows = await ctx.repo.raw(
      "SELECT COUNT(*) AS n FROM favorite_ask_embeddings WHERE user_id = ?",
      [USER],
    );
    expect(Number(rows[0]?.n)).toBe(0);
  });
});

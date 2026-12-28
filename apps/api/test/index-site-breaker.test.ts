/**
 * 向量化失败熔断守卫（2026-12-28 生产慢研究）：
 * 生产 embedding 模型因 sharp linux-x64 缺失永久不可用时，
 * 每次 indexSitesBatch 都重走编码失败路径并往 capabilities.notes
 * 无界 push 同一条长错误（health 实测 notes 已堆 3 条、misses 15570）。
 * 锁口径：首次失败记一条 note 并熔断冷却，冷却期内直接跳过
 * （不再调编码器、不再堆 note）；成功后熔断复位。
 */
import { describe, expect, it, vi } from "vitest";
import { indexSitesBatch, resetIndexSiteBreakerForTest } from "../src/index-site.ts";
import type { AppContext } from "../src/context.ts";

function fakeCtx(encodeBatch: () => Promise<Float32Array[]>) {
  const notes: string[] = [];
  const ctx = {
    embedding: { encodeBatch, encode: vi.fn() },
    capabilities: { notes },
    vectors: { upsert: vi.fn(async () => {}) },
    repo: { saveEmbeddingsBatch: vi.fn(async () => {}) },
    config: { embedding: { model: "test-model" } },
  };
  return { ctx: ctx as unknown as AppContext, notes };
}

const sites = [{ id: "s1", title: "t", description: null, url: "https://example.com" }];

describe("indexSitesBatch 向量化失败熔断", () => {
  it("失败后冷却期内跳过编码且 note 只记一条", async () => {
    resetIndexSiteBreakerForTest();
    const encodeBatch = vi.fn(async () => {
      throw new Error("embedding 模型不可用: sharp missing");
    });
    const { ctx, notes } = fakeCtx(encodeBatch);
    await indexSitesBatch(ctx, sites);
    await indexSitesBatch(ctx, sites);
    await indexSitesBatch(ctx, sites);
    expect(encodeBatch).toHaveBeenCalledTimes(1);
    expect(notes.filter((n) => n.startsWith("批量向量化失败"))).toHaveLength(1);
  });

  it("成功后熔断复位，后续批次照常编码", async () => {
    resetIndexSiteBreakerForTest();
    const encodeBatch = vi.fn(async () => [new Float32Array([1, 0])]);
    const { ctx, notes } = fakeCtx(encodeBatch);
    await indexSitesBatch(ctx, sites);
    await indexSitesBatch(ctx, sites);
    expect(encodeBatch).toHaveBeenCalledTimes(2);
    expect(notes).toHaveLength(0);
  });
});

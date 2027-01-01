/**
 * 站点向量化失败 note 去重守卫。
 *
 * 历史：2026-12-28 生产慢研究在此加了本地熔断（首次失败冷却 10 分钟
 * 跳过编码 + note 去重）。2026-12-29 全站审计 A3/A4/A8 后熔断收敛到
 * embedding 服务层统一处理（见 packages/ai/test/embedding-breaker.test.ts：
 * 连续失败达阈值后服务层快速抛 EmbeddingUnavailableError），本调用点
 * 删除本地熔断状态、只保留 note 去重。本守卫按新行为改写（不删除）：
 * 同型失败 note 只记一条；编码尝试本身由服务层熔断快速失败，
 * 调用点不再自行跳过（替身编码器下每次调用都会尝试）。
 */
import { describe, expect, it, vi } from "vitest";
import { indexSitesBatch } from "../src/index-site.ts";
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

describe("indexSitesBatch 向量化失败 note 去重（熔断在服务层）", () => {
  it("连续失败 note 只记一条", async () => {
    const encodeBatch = vi.fn(async () => {
      throw Object.assign(new Error("embedding 模型不可用: sharp missing"), {
        code: "EMBEDDING_UNAVAILABLE",
      });
    });
    const { ctx, notes } = fakeCtx(encodeBatch);
    await indexSitesBatch(ctx, sites);
    await indexSitesBatch(ctx, sites);
    await indexSitesBatch(ctx, sites);
    expect(notes.filter((n) => n.startsWith("批量向量化失败"))).toHaveLength(1);
  });

  it("成功后照常编码且不记 note", async () => {
    const encodeBatch = vi.fn(async () => [new Float32Array([1, 0])]);
    const { ctx, notes } = fakeCtx(encodeBatch);
    await indexSitesBatch(ctx, sites);
    await indexSitesBatch(ctx, sites);
    expect(encodeBatch).toHaveBeenCalledTimes(2);
    expect(notes).toHaveLength(0);
  });
});

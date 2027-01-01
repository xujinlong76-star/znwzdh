/**
 * 插件向量化失败 note 去重守卫（2026-12-29 全站审计 A4）：
 * index-plugin 此前与 index-site「同构」注释已漂移——编码失败时
 * capabilities.notes 无去重无上限 push，removePluginIndex 同样无界，
 * 模型永久不可用时 health notes 堆积、响应放大。熔断本体收敛到
 * embedding 服务层（见 packages/ai/test/embedding-breaker.test.ts），
 * 本文件锁调用点侧口径：同型失败 note 只记一条，成功照常索引。
 */
import { describe, expect, it, vi } from "vitest";
import { indexPluginsBatch, removePluginIndex } from "../src/index-plugin.ts";
import type { AppContext } from "../src/context.ts";

function unavailableError() {
  return Object.assign(new Error("embedding 模型不可用: sharp missing"), {
    code: "EMBEDDING_UNAVAILABLE",
  });
}

function fakeCtx(encodeBatch: () => Promise<Float32Array[]>) {
  const notes: string[] = [];
  const ctx = {
    embedding: { encodeBatch, encode: vi.fn() },
    capabilities: { notes },
    pluginVectors: { upsert: vi.fn(async () => {}), remove: vi.fn(async () => {}) },
    repo: {
      withTransaction: vi.fn(async (fn: () => Promise<void>) => fn()),
      savePluginEmbedding: vi.fn(async () => {}),
      deletePluginEmbedding: vi.fn(async () => {}),
      getPluginBySlug: vi.fn(async () => null),
    },
    config: { embedding: { model: "test-model" } },
  };
  return { ctx: ctx as unknown as AppContext, notes, raw: ctx };
}

const plugins = [
  { slug: "p1", name: "插件一", description: null, kind: "theme", tags: [] },
];

describe("indexPluginsBatch 失败 note 去重", () => {
  it("连续 3 次编码失败 note 只记一条", async () => {
    const encodeBatch = vi.fn(async () => {
      throw unavailableError();
    });
    const { ctx, notes } = fakeCtx(encodeBatch);
    await indexPluginsBatch(ctx, plugins);
    await indexPluginsBatch(ctx, plugins);
    await indexPluginsBatch(ctx, plugins);
    expect(notes.filter((n) => n.startsWith("插件向量化失败"))).toHaveLength(1);
  });

  it("removePluginIndex 连续失败 note 只记一条", async () => {
    const { ctx, notes, raw } = fakeCtx(vi.fn(async () => []));
    raw.pluginVectors.remove = vi.fn(async () => {
      throw new Error("vec store down");
    });
    await removePluginIndex(ctx, "p1");
    await removePluginIndex(ctx, "p1");
    await removePluginIndex(ctx, "p1");
    expect(notes.filter((n) => n.startsWith("插件向量清理失败"))).toHaveLength(1);
  });

  it("成功后照常索引且不记 note", async () => {
    const encodeBatch = vi.fn(async () => [new Float32Array([1, 0])]);
    const { ctx, notes, raw } = fakeCtx(encodeBatch);
    await indexPluginsBatch(ctx, plugins);
    await indexPluginsBatch(ctx, plugins);
    expect(encodeBatch).toHaveBeenCalledTimes(2);
    expect(raw.pluginVectors.upsert).toHaveBeenCalledTimes(2);
    expect(notes).toHaveLength(0);
  });
});

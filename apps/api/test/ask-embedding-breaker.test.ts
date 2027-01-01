/**
 * ask 语义路熔断守卫（2026-12-29 全站审计 A8）：
 * semanticAskCandidatesPersisted 此前 catch 不区分错误来源——编码本身
 * 失败（模型不可用）时也无条件回落 semanticAskCandidates，把 query +
 * 全语料失败路径再走一遍。锁口径：EmbeddingUnavailableError 直接
 * 返回 available=false 不回落重编码；仅持久层读/写错误才回落。
 */
import { describe, expect, it, vi } from "vitest";
import { semanticAskCandidatesPersisted, type AskEmbedder } from "../src/ask-retrieval.ts";
import type { AskCandidate } from "../src/ask.ts";

const corpus: AskCandidate[] = [
  {
    siteId: "s1",
    title: "演示工具",
    url: "https://example.com",
    description: null,
    note: null,
    tags: [],
    folderId: null,
    createdAt: 1,
  },
];

function unavailableError() {
  return Object.assign(new Error("embedding 模型不可用: 熔断冷却中"), {
    code: "EMBEDDING_UNAVAILABLE",
  });
}

describe("semanticAskCandidatesPersisted 熔断区分", () => {
  it("编码不可用时不回落重编码：encode 只调 1 次、available=false", async () => {
    const encode = vi.fn(async () => {
      throw unavailableError();
    });
    const encodeBatch = vi.fn(async () => [new Float32Array([1, 0])]);
    const embed: AskEmbedder = { encode, encodeBatch, model: "m", dim: 2 };
    const ctx = {
      repo: {
        getFavoriteAskEmbeddings: vi.fn(async () => new Map()),
        saveFavoriteAskEmbeddingsBatch: vi.fn(async () => {}),
      },
    };
    const out = await semanticAskCandidatesPersisted(
      ctx as never,
      "user-1",
      embed,
      "演示",
      corpus,
      0.4,
    );
    expect(out).toEqual({ candidates: [], available: false });
    expect(encode).toHaveBeenCalledTimes(1);
    expect(encodeBatch).not.toHaveBeenCalled();
  });

  it("持久层读失败仍回落纯编码路径（回落设计本意不丢）", async () => {
    const encode = vi.fn(async () => new Float32Array([1, 0]));
    const encodeBatch = vi.fn(async (texts: string[]) =>
      texts.map(() => new Float32Array([1, 0])),
    );
    const embed: AskEmbedder = { encode, encodeBatch, model: "m", dim: 2 };
    const ctx = {
      repo: {
        getFavoriteAskEmbeddings: vi.fn(async () => {
          throw new Error("db read failed");
        }),
        saveFavoriteAskEmbeddingsBatch: vi.fn(async () => {}),
      },
    };
    const out = await semanticAskCandidatesPersisted(
      ctx as never,
      "user-1",
      embed,
      "演示",
      corpus,
      0.4,
    );
    expect(out.available).toBe(true);
    expect(out.candidates).toHaveLength(1);
    // 持久版先编码 query、回落后纯编码路径再编码 query + 语料
    expect(encodeBatch).toHaveBeenCalledTimes(1);
  });
});

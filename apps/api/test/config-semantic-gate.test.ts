/**
 * 语义相似度闸门的配置解析（AI-5）。
 *
 * 默认值 0.40 不是拍脑袋：来自 bge-small-zh-v1.5 的真实标定
 * （deliverables/ai5-vector-2026-10-30），保留 96.9% 相关命中、剔除 73% 噪声。
 * 这里锁住「默认值不能被悄悄改掉」以及越界值的钳制口径：
 * 负数会被当成「关闭」（意外的宽松），>1 会剔除一切（语义通道静默失效）。
 */
import { afterEach, describe, expect, it, afterAll, vi } from "vitest";
import { loadConfig } from "../src/config.ts";

function cfg(search?: { semanticMinSimilarity: number }) {
  return loadConfig({
    mode: "lite",
    sqlitePath: ":memory:",
    corsOrigins: ["*"],
    ...(search ? { search } : {}),
  });
}

afterEach(() => {
  delete process.env.NAVHUB_SEMANTIC_MIN_SIMILARITY;
  delete process.env.NAVHUB_SEARCH_SEMANTIC_DEADLINE_MS;
  delete process.env.NAVHUB_SEARCH_EMBED_DEADLINE_MS;
  delete process.env.NAVHUB_SEARCH_SOFT_DEADLINE_MS;
  delete process.env.NAVHUB_EMBED_MAX_INFLIGHT;
  delete process.env.NAVHUB_EMBED_INTERACTIVE_QUEUE_MAX;
  delete process.env.NAVHUB_EMBED_BACKGROUND_QUEUE_MAX;
});

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

describe("NAVHUB_SEMANTIC_MIN_SIMILARITY", () => {
  it("默认 0.40", () => {
    expect(cfg().search.semanticMinSimilarity).toBe(0.4);
  });

  it("环境变量覆盖", () => {
    process.env.NAVHUB_SEMANTIC_MIN_SIMILARITY = "0.55";
    expect(cfg().search.semanticMinSimilarity).toBe(0.55);
  });

  it("负值钳到 0（关闭），而不是被当成负阈值静默放宽", () => {
    process.env.NAVHUB_SEMANTIC_MIN_SIMILARITY = "-0.3";
    expect(cfg().search.semanticMinSimilarity).toBe(0);
  });

  it("大于 1 钳到 1，而不是让语义通道全体静默消失", () => {
    process.env.NAVHUB_SEMANTIC_MIN_SIMILARITY = "2.5";
    expect(cfg().search.semanticMinSimilarity).toBe(1);
  });

  it("非数字回退到默认值", () => {
    process.env.NAVHUB_SEMANTIC_MIN_SIMILARITY = "abc";
    expect(cfg().search.semanticMinSimilarity).toBe(0.4);
  });

  it("测试装配的 overrides 可显式关闭（部分覆盖不影响其它字段）", () => {
    const c = cfg({ semanticMinSimilarity: 0 });
    expect(c.search.semanticMinSimilarity).toBe(0);
    // 回归：新增 search 段不能挤掉既有顶层配置
    expect(c.mode).toBe("lite");
    expect(c.embedding.model).toBeTruthy();
  });
});

describe("语义 deadline / 调度队列配置（线64 缺口一）", () => {
  it("默认值：semantic 700 / embed 500 / 软上限 1500；在途 2、队列 16/64", () => {
    const c = cfg();
    expect(c.search.semanticDeadlineMs).toBe(700);
    expect(c.search.embedDeadlineMs).toBe(500);
    expect(c.search.searchSoftDeadlineMs).toBe(1_500);
    expect(c.embedding.maxInFlight).toBe(2);
    expect(c.embedding.interactiveQueueMax).toBe(16);
    expect(c.embedding.backgroundQueueMax).toBe(64);
  });

  it("环境变量覆盖；0 是显式关闭开关保留，负数钳到 0", () => {
    process.env.NAVHUB_SEARCH_SEMANTIC_DEADLINE_MS = "0";
    process.env.NAVHUB_SEARCH_EMBED_DEADLINE_MS = "-5";
    process.env.NAVHUB_EMBED_MAX_INFLIGHT = "4";
    const c = cfg();
    expect(c.search.semanticDeadlineMs).toBe(0);
    expect(c.search.embedDeadlineMs).toBe(0);
    expect(c.embedding.maxInFlight).toBe(4);
  });
});

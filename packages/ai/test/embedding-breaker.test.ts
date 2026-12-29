/**
 * embedding 服务层统一熔断守卫（2026-12-29 全站审计 A3/A4/A8）：
 * 此前熔断只补在 index-site 单个调用点，服务层无失败记忆——模型永久
 * 不可用时每次调用都重走整批失败路径，encodeBatch 首错后其余条目
 * 仍全部排队编码。锁口径：连续基础设施失败达阈值后快速抛类型化
 * EmbeddingUnavailableError 且不再调推理；缓存命中照常返回；冷却
 * 到期只放行 1 个探针；空输入不计入熔断；encodeBatch 首错即停
 * 提交新条目（推理调用 ≤ 在途上限 4，而非整批 100）。
 */
import { afterAll, describe, expect, it, vi } from "vitest";

const { mockEnv, mockPipeline } = vi.hoisted(() => ({
  mockEnv: {} as Record<string, unknown>,
  mockPipeline: vi.fn(),
}));

vi.mock("@huggingface/transformers", () => ({
  pipeline: mockPipeline,
  env: mockEnv,
}));

// isolate:false 卫生：mock 实例驻留模块缓存，不清理会带偏同 worker 后续文件。
afterAll(() => {
  vi.resetModules();
});

import {
  createEmbeddingService,
  EmbeddingUnavailableError,
  isEmbeddingUnavailableError,
} from "../src/embedding.ts";

async function flushMicrotasks(rounds = 30) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

describe("embedding 服务层熔断", () => {
  it("连续失败达阈值后快速失败且不再调推理，错误为类型化不可用", async () => {
    const extractor = vi.fn(async () => {
      throw new Error("sharp missing");
    });
    mockPipeline.mockResolvedValue(extractor);
    const svc = createEmbeddingService({ useWorker: false, dim: 2 });
    for (const t of ["a1", "a2", "a3"]) {
      const err = await svc.encode(t).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(EmbeddingUnavailableError);
      expect(isEmbeddingUnavailableError(err)).toBe(true);
      expect((err as Error).message).toContain("sharp missing");
    }
    expect(extractor).toHaveBeenCalledTimes(3);
    const err = await svc.encode("a4").catch((e: unknown) => e);
    expect(isEmbeddingUnavailableError(err)).toBe(true);
    // 熔断 open：不再进推理
    expect(extractor).toHaveBeenCalledTimes(3);
    await svc.close?.();
  });

  it("熔断 open 期缓存命中照常返回；冷却到期只放行 1 个探针，成功复位", async () => {
    let now = 1_000_000;
    let mode: "ok" | "fail" | "gate" = "ok";
    let releaseGate: ((v: { data: number[] }) => void) | null = null;
    const extractor = vi.fn(async () => {
      if (mode === "fail") throw new Error("model down");
      if (mode === "gate") {
        return new Promise<{ data: number[] }>((resolve) => {
          releaseGate = resolve;
        });
      }
      return { data: [0.5, 0.5] };
    });
    mockPipeline.mockResolvedValue(extractor);
    const svc = createEmbeddingService(
      { useWorker: false, dim: 2 },
      { breakerCooldownMs: 600_000, now: () => now },
    );
    await svc.encode("cached-text");
    mode = "fail";
    for (const t of ["f1", "f2", "f3"]) {
      await expect(svc.encode(t)).rejects.toThrow("model down");
    }
    expect(extractor).toHaveBeenCalledTimes(4);
    // 缓存命中不误伤
    const hit = await svc.encode("cached-text");
    expect(Array.from(hit)).toEqual([0.5, 0.5]);
    await expect(svc.encode("other")).rejects.toSatisfy(isEmbeddingUnavailableError);
    expect(extractor).toHaveBeenCalledTimes(4);

    // 冷却到期：只放行 1 个探针，并发其余仍快速失败
    now += 600_001;
    mode = "gate";
    const probe = svc.encode("probe-text");
    await flushMicrotasks();
    expect(extractor).toHaveBeenCalledTimes(5);
    await expect(svc.encode("concurrent")).rejects.toSatisfy(isEmbeddingUnavailableError);
    expect(extractor).toHaveBeenCalledTimes(5);
    releaseGate!({ data: [0.5, 0.5] });
    await expect(probe).resolves.toBeInstanceOf(Float32Array);

    // 探针成功复位：照常编码
    mode = "ok";
    await expect(svc.encode("after-reset")).resolves.toBeInstanceOf(Float32Array);
    await svc.close?.();
  });

  it("探针失败重新 open，后续快速失败不再调推理", async () => {
    let now = 2_000_000;
    const extractor = vi.fn(async () => {
      throw new Error("still down");
    });
    mockPipeline.mockResolvedValue(extractor);
    const svc = createEmbeddingService(
      { useWorker: false, dim: 2 },
      { breakerCooldownMs: 600_000, now: () => now },
    );
    for (const t of ["b1", "b2", "b3"]) {
      await expect(svc.encode(t)).rejects.toThrow("still down");
    }
    now += 600_001;
    await expect(svc.encode("probe")).rejects.toThrow("still down");
    expect(extractor).toHaveBeenCalledTimes(4);
    await expect(svc.encode("after-probe-fail")).rejects.toSatisfy(
      isEmbeddingUnavailableError,
    );
    expect(extractor).toHaveBeenCalledTimes(4);
    await svc.close?.();
  });

  it("空输入不计入熔断：连抛 5 次后正常文本仍可编码", async () => {
    const extractor = vi.fn(async () => ({ data: [0.25, 0.25] }));
    mockPipeline.mockResolvedValue(extractor);
    const svc = createEmbeddingService({ useWorker: false, dim: 2 });
    for (let i = 0; i < 5; i++) {
      await expect(svc.encode("   ")).rejects.toThrow("embedding 输入为空");
    }
    await expect(svc.encode("normal")).resolves.toBeInstanceOf(Float32Array);
    expect(extractor).toHaveBeenCalledTimes(1);
    await svc.close?.();
  });

  it("encodeBatch 首错即停：100 条首条失败时推理调用 ≤4 而非 100", async () => {
    // 只有首条失败、其余成功：旧实现 Promise.all 首错 reject 后，
    // 其余 3 个 runner 不停、继续把整批 100 条全部编码完（A3 真实旧错；
    // 全条失败时每个 runner 自行抛错退出，反而测不出不取消）。
    const extractor = vi.fn(async (text: string) => {
      if (text === "batch-0") throw new Error("batch down");
      return { data: [0.5, 0.5] };
    });
    mockPipeline.mockResolvedValue(extractor);
    const svc = createEmbeddingService({ useWorker: false, dim: 2 });
    const texts = Array.from({ length: 100 }, (_, i) => `batch-${i}`);
    await expect(svc.encodeBatch(texts)).rejects.toThrow("batch down");
    // 等后台协程跑完：旧实现 Promise.all 首错 reject 后其余 runner
    // 仍继续提交整批，不等这一轮会把「还没提交完」误判成已取消。
    await flushMicrotasks(3000);
    expect(extractor.mock.calls.length).toBeLessThanOrEqual(4);
    await svc.close?.();
  });
});

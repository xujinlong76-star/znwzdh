/**
 * 服务端取数的有界性：中枢挂死时 `hubGet` 必须**在有限时间内失败**，而不是一直挂着。
 *
 * 为什么单独钉这一条：`hubGet` 的失败路径（返回 null → 调用方降级）早就存在，
 * 但「一直不返回」不会走到那条路径——TCP 连上却不回包时，没有超时的 fetch
 * 会把 RSC 渲染和 ISR 后台再生一起挂在原地，表现是页面无响应而不是降级页。
 * 这类故障在监控上比 500 更难发现，所以超时必须是默认行为而不是调用方记得传。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

/** 模块在载入时读 env，重置模块图后再动态 import（与 hub-internal-token.test.ts 同口径） */
async function loadHub() {
  vi.resetModules();
  return import("@/lib/server/hub");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.NAVHUB_INTERNAL_TOKEN;
});

describe("hubGet 的超时", () => {
  it("默认 10s：AbortSignal.timeout(10_000)，且 next.revalidate 语义不受影响", async () => {
    const timeoutArgs: number[] = [];
    const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      timeoutArgs.push(ms);
      return new AbortController().signal;
    });
    const inits: RequestInit[] = [];
    vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
      inits.push(init ?? {});
      return { ok: true, status: 200, json: async () => ({ ok: 1 }) } as Response;
    });

    const { hubGet } = await loadHub();
    // 实时读（revalidate<=0）：默认 10s 超时信号必须挂上。
    await expect(hubGet("/api/sites", 0)).resolves.toEqual({ ok: 1 });

    expect(timeoutArgs).toEqual([10_000]);
    expect(inits[0]?.signal).toBeInstanceOf(AbortSignal);
    // 超时与缓存是两件事：缓存读（revalidate>0）声明 next.revalidate；
    // Cache Components 下带信号的 fetch 在预渲染期会被判为运行时数据，
    // 故缓存读不带信号（见 lib/server/hub.ts 的口径注释）。
    await expect(hubGet("/api/sites", 60)).resolves.toEqual({ ok: 1 });
    expect((inits[1] as { next?: { revalidate: number } }).next?.revalidate).toBe(60);
    expect(inits[1]?.signal).toBeUndefined();
    spy.mockRestore();
  });

  it("上游挂死时按传入的超时降级为 null（有界失败，不把渲染拖死）", async () => {
    vi.stubGlobal("fetch", (_input: unknown, init?: RequestInit) => {
      // 模拟「连接建立了但永远不回包」：只有 signal 中止才 reject
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) return;
        signal.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")),
        );
      });
    });

    const { hubGet } = await loadHub();
    const started = Date.now();
    await expect(hubGet("/api/sites", 0, 30)).resolves.toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("缓存读（revalidate>0）挂死时同样有界降级，且不挂 signal（保住 Data Cache）", async () => {
    // 2026-12-14：/search 的附加块曾传 (60, 3000)，但旧实现只在 revalidate<=0 时挂
    // signal → 3000ms 是死参数，缓存读会无界等待。改为 race 后的期望：
    // ① init 里不得出现 signal（否则 Data Cache 失效）② 调用方仍在超时内拿到 null。
    const inits: RequestInit[] = [];
    vi.stubGlobal("fetch", (_input: unknown, init?: RequestInit) => {
      inits.push(init ?? {});
      // 永远不回包：模拟上游挂死
      return new Promise<Response>(() => {});
    });

    const { hubGet } = await loadHub();
    const started = Date.now();
    await expect(hubGet("/api/sites", 60, 30)).resolves.toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
    // 缓存语义必须保住：声明了 next.revalidate，且不带 signal
    expect((inits[0] as { next?: { revalidate: number } }).next?.revalidate).toBe(60);
    expect(inits[0]?.signal).toBeUndefined();
  });

  it("响应头已到但 body 挂死时同样有界降级（body 读取纳入同一 deadline）", async () => {
    // 2026-12-14 运维实测：只在 fetch() 外套 race 只能约束到响应头，
    // 3MB 级大包的 body 读取仍可无界挂死。这条钉死「res.ok 后读 body 也在 deadline 内」。
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: {
        getReader: () => ({
          // read() 永不 resolve —— 模拟 body 流挂死
          read: () => new Promise<{ done: boolean; value?: Uint8Array }>(() => {}),
          cancel: async () => {},
          releaseLock: () => {},
        }),
      },
    }) as unknown as Response);

    const { hubGet } = await loadHub();
    const started = Date.now();
    await expect(hubGet("/api/sites", 60, 40)).resolves.toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("timeoutMs <= 0 显式关闭超时（与 hubGetProbe 的口径一致）", async () => {
    const inits: RequestInit[] = [];
    vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
      inits.push(init ?? {});
      return { ok: true, status: 200, json: async () => ({ ok: 1 }) } as Response;
    });

    const { hubGet } = await loadHub();
    await hubGet("/api/sites", 0, 0);
    expect(inits[0]?.signal).toBeUndefined();
  });

  it("非 2xx 仍然折叠成 null（超时改造不改失败三分法的输入）", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 503, json: async () => ({}) }) as Response);
    const { hubGet } = await loadHub();
    await expect(hubGet("/api/sites")).resolves.toBeNull();
  });
});

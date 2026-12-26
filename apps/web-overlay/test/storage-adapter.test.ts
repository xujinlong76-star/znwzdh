/**
 * http 存储适配器：连接熔断器与故障分类测试。
 *
 * 覆盖本次修复的三个核心行为：
 *   1. 连接级故障（fetch 抛出）与「中枢活着但报错」（HTTP 5xx / 畸形 JSON）
 *      必须被区分开 —— 后者不能跳闸；
 *   2. 跳闸后进入冷静期：期间不发新连接，直接快速失败；
 *   3. 告警按冷静期窗口去重（每窗一条 warn），恢复时输出一条 info。
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  createHttpAdapter,
  resolveAdapterKind,
  StorageError,
  type HttpAdapterOptions,
} from "../src/lib/storage-adapter";

const BASE = "http://127.0.0.1:8787";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** 收集 console 输出，测试结束后自动恢复 */
function spyConsole() {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  return { warn, error, info };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("resolveAdapterKind", () => {
  it("缺省为 http", () => {
    expect(resolveAdapterKind({})).toBe("http");
  });

  it("接受 github / http / sqlite", () => {
    expect(resolveAdapterKind({ STORAGE_ADAPTER: "GitHub" })).toBe("github");
    expect(resolveAdapterKind({ STORAGE_ADAPTER: "sqlite" })).toBe("sqlite");
  });

  it("拒绝未知值", () => {
    expect(() => resolveAdapterKind({ STORAGE_ADAPTER: "redis" })).toThrowError(StorageError);
  });
});

describe("createHttpAdapter 正常路径", () => {
  it("read 返回解析后的 JSON，且不产生任何日志", async () => {
    const { warn, error, info } = spyConsole();
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ basic: { title: "中枢标题" } }));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });

    const data = await adapter.read("src/navsphere/content/site.json");
    expect(data).toEqual({ basic: { title: "中枢标题" } });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(BASE + "/api/storage?path=" + encodeURIComponent("src/navsphere/content/site.json"));
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it("read 请求带按路径生成的 Data Cache 标签（写侧才能定点失效）", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      revalidateS: 60,
    });

    // 用 site.json 而不是 videos.json：后者体积超过 fetch 缓存上限，
    // 根本不进 Data Cache（见文件末尾「装不进 Data Cache 的大文档改为实时读」）
    await adapter.read("src/navsphere/content/site.json");

    const init = fetchImpl.mock.calls[0][1] as RequestInit & {
      next?: { revalidate?: number; tags?: string[] };
    };
    expect(init.next?.tags).toEqual(["storage:src/navsphere/content/site.json"]);
  });

  it("version 请求不吃缓存（no-store）：旧版本号会让写入白撞 409", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ version: 7 }));
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      revalidateS: 60,
    });

    // version 在 StorageAdapter 上是可选能力（github/sqlite 后端没有）
    expect(adapter.version).toBeDefined();
    expect(await adapter.version!("src/navsphere/content/videos.json")).toBe(7);

    const init = fetchImpl.mock.calls[0][1] as RequestInit & { next?: unknown };
    expect(init.cache).toBe("no-store");
    expect(init.next).toBeUndefined();
  });

  it("write 返回 note 并 PUT 到 /api/storage", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ note: "ok" }));
    const adapter = createHttpAdapter({ baseUrl: BASE + "/", fetchImpl: fetchImpl as unknown as typeof fetch });

    const res = await adapter.write("p.json", "{}", "msg");
    expect(res).toEqual({ ok: true, note: "ok" });
    expect(fetchImpl.mock.calls[0][0]).toBe(BASE + "/api/storage");
    expect((fetchImpl.mock.calls[0][1] as RequestInit).method).toBe("PUT");
  });
});

describe("故障分类：连接级 vs 中枢活着但报错", () => {
  it("fetch 抛出（ECONNREFUSED / fetch failed）-> unreachable=true，跳闸并 warn 一次", async () => {
    const { warn, error } = spyConsole();
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(adapter.read("site.json")).rejects.toMatchObject({
      name: "StorageError",
      unreachable: true,
    });
    // 报错信息要能认出是哪个中枢
    await expect(adapter.read("site.json")).rejects.toThrow(/127\.0\.0\.1:8787/);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled(); // 关键：连接级故障不再按 error 刷屏
  });

  it("中枢返回 500 -> unreachable=false，带 status，且不跳闸（下次照常尝试连接）", async () => {
    const { warn } = spyConsole();
    const fetchImpl = vi.fn().mockImplementation(() => jsonResponse("内部错误", 500));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(adapter.read("site.json")).rejects.toMatchObject({
      name: "StorageError",
      status: 500,
      unreachable: false,
    });
    await expect(adapter.read("site.json")).rejects.toMatchObject({ status: 500 });
    // 两次都真发了请求：5xx 说明中枢活着，熔断器不该介人
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(warn).not.toHaveBeenCalled();
  });

  it("中枢响应不是合法 JSON -> unreachable=false，不跳闸", async () => {
    const fetchImpl = vi.fn().mockImplementation(() => new Response("<html>gateway</html>", { status: 200 }));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(adapter.read("site.json")).rejects.toMatchObject({
      name: "StorageError",
      unreachable: false,
    });
    await expect(adapter.read("site.json")).rejects.toThrow(/不是合法 JSON/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("连接熔断器", () => {
  it("冷静期内读/写直接快速失败，不再发起连接", async () => {
    vi.useFakeTimers();
    const { warn } = spyConsole();
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });

    // 第一次：真发连接 -> 失败 -> 跳闸
    await expect(adapter.read("site.json")).rejects.toMatchObject({ unreachable: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);

    // 冷静期内：读 3 次 + 写 1 次，全部快速失败，一次连接都不发
    for (let i = 0; i < 3; i++) {
      await expect(adapter.read("site.json")).rejects.toMatchObject({ unreachable: true });
    }
    await expect(adapter.write("site.json", "{}", "m")).rejects.toMatchObject({ unreachable: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1); // 整个窗口只有一条告警
  });

  it("冷静期结束后重新尝试；成功后复位并输出一条恢复日志", async () => {
    vi.useFakeTimers();
    const { warn, info } = spyConsole();
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockImplementation(() => jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(adapter.read("site.json")).rejects.toMatchObject({ unreachable: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // 推进到冷静期边界：允许再次尝试
    vi.advanceTimersByTime(5_000);
    await expect(adapter.read("site.json")).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0][0]).toContain("连接已恢复");

    // 已复位：下一次读正常发连接，且无额外日志
    await adapter.read("site.json");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(info).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("冷静期后再次失败 -> 新窗口重新 warn 一条（不是每个请求一条）", async () => {
    vi.useFakeTimers();
    const { warn } = spyConsole();
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(adapter.read("site.json")).rejects.toMatchObject({ unreachable: true });
    vi.advanceTimersByTime(5_000);
    await expect(adapter.read("site.json")).rejects.toMatchObject({ unreachable: true });
    await expect(adapter.read("site.json")).rejects.toMatchObject({ unreachable: true }); // 新窗口冷静期内，不再 warn
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("cooldownMs=0 时熔断关闭：每次请求都尝试连接", async () => {
    spyConsole();
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const opts: HttpAdapterOptions = { baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch, cooldownMs: 0 };
    const adapter = createHttpAdapter(opts);

    await expect(adapter.read("site.json")).rejects.toMatchObject({ unreachable: true });
    await expect(adapter.read("site.json")).rejects.toMatchObject({ unreachable: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("共享 cooldownState：fresh 档跳闸后缓存档同窗快速失败，不再各等一次超时", async () => {
    vi.useFakeTimers();
    const { warn } = spyConsole();
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const cooldownState = { unreachableUntil: 0 };
    const fresh = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      cooldownState,
    });
    const cached = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      cooldownState,
    });

    // fresh 档真发连接失败跳闸；缓存档在同一冷静窗内不发新连接
    await expect(fresh.read("navigation-index.json")).rejects.toMatchObject({ unreachable: true });
    await expect(cached.read("navigation-index.json")).rejects.toMatchObject({ unreachable: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);

    // 未注入共享状态的实例保持隔离（历史行为/测试隔离不变）
    const isolated = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(isolated.read("site.json")).rejects.toMatchObject({ unreachable: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("读请求的 Data Cache（next.revalidate）", () => {
  /** 取最近一次 fetch 的 init（含 next 扩展字段） */
  function lastInit(fetchImpl: ReturnType<typeof vi.fn>): RequestInit & { next?: { revalidate?: number; tags?: string[] } } {
    return fetchImpl.mock.calls.at(-1)?.[1] as RequestInit & { next?: { revalidate?: number; tags?: string[] } };
  }

  it("默认 read 带 next.revalidate=60（首页 TTFB 不再每次打穿中枢）", async () => {
    spyConsole();
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });

    await adapter.read("site.json");
    expect(lastInit(fetchImpl).next).toEqual({ revalidate: 60, tags: ["storage:site.json"] });
  });

  it("revalidateS 可覆盖（部署侧按内容变更频率调档）", async () => {
    spyConsole();
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch, revalidateS: 300 });

    await adapter.read("site.json");
    expect(lastInit(fetchImpl).next).toEqual({ revalidate: 300, tags: ["storage:site.json"] });
  });

  // 2026-12-05 改口径：revalidateS=0 不再是纯 no-store。静态/ISR 路由的
  // 再生成不允许 no-store fetch，Next 抛 static-to-dynamic 把整页冻结在
  // 构建期快照上，catch 后改缓存重试也救不回（Next 已记录动态 bailout）。
  // 「实时档」落地为 1 秒 Data Cache 下限 + 失效标签：静态路由可再生成，
  // 写入后至多约 1 秒可见。旧断言（no-store 且无 next）锁定的正是会让
  // prod E2E 首页恒 degraded 的行为，故按新行为改写。
  it("revalidateS=0 时用 1 秒近实时缓存（纯 no-store 会让 ISR 首页冻结）", async () => {
    spyConsole();
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch, revalidateS: 0 });

    await adapter.read("site.json");
    expect(lastInit(fetchImpl).cache).toBeUndefined();
    expect(lastInit(fetchImpl).next).toEqual({ revalidate: 1, tags: ["storage:site.json"] });
  });

  it("tags 只在真的进 Data Cache 时附加（写侧 revalidateTag 的抓手）", async () => {
    spyConsole();
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      tags: ["navhub-hub"],
    });

    await adapter.read("site.json");
    expect(lastInit(fetchImpl).next).toEqual({ revalidate: 60, tags: ["navhub-hub", "storage:site.json"] });
  });

  it("revalidateS=0 时 tags 照常附加（1 秒缓存靠标签做写后立即失效）", async () => {
    spyConsole();
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      revalidateS: 0,
      tags: ["navhub-hub"],
    });

    await adapter.read("site.json");
    expect(lastInit(fetchImpl).cache).toBeUndefined();
    expect(lastInit(fetchImpl).next).toEqual({ revalidate: 1, tags: ["navhub-hub", "storage:site.json"] });
  });

  it("write（PUT）永远不带 next —— 写不过缓存", async () => {
    spyConsole();
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ note: "ok" }));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });

    await adapter.write("p.json", "{}", "msg");
    expect(lastInit(fetchImpl).next).toBeUndefined();
    expect(lastInit(fetchImpl).method).toBe("PUT");
  });

  it("带 token 的部署也照常附带选项（Next 对鉴权 fetch 不缓存是它的安全默认，适配器只管附上）", async () => {
    spyConsole();
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch, token: "t0ken" });

    await adapter.read("site.json");
    expect(lastInit(fetchImpl).next).toEqual({ revalidate: 60, tags: ["storage:site.json"] });
    expect((lastInit(fetchImpl).headers as Record<string, string>).Authorization).toBe("Bearer t0ken");
  });
});

describe("装不进 Data Cache 的大文档改为实时读", () => {
  /** 取最近一次 fetch 的 init（含 next 扩展字段） */
  function lastInit(fetchImpl: ReturnType<typeof vi.fn>): RequestInit & { next?: { revalidate?: number; tags: string[] } } {
    return fetchImpl.mock.calls.at(-1)?.[1] as RequestInit & { next?: { revalidate?: number; tags: string[] } };
  }

  // Next 的 fetch 缓存单条目上限 2MB。超限的新数据写不进去，而**旧条目不会因为
  // 写不进去被清掉**——页面于是无限期读最早那份「还装得下」的快照，只在日志里
  // 留一行 WARN。实测事故：中枢 2026-11-05 22:50 的 navigation.json（1365 条，
  // 898KB）进了 fetch-cache，之后数据涨到 4841 条（序列化 3.03MB），每次再生都
  // 失败，首屏就此停在两天前的目录上。
  //
  // 2026-11-11 起豁免只剩真超限的两份：videos.json（7MB+）与
  // resource-metadata.json。navigation.json 已移出（人工策划快照约 0.2MB）：
  // no-store 读出现在 ISR 首页的渲染树里，运行时再生成必抛
  // `Page changed from static to dynamic at runtime`，整页冻结在构建期
  // 快照上——比要防的旧快照更糟。移出后的回归护栏是体积预警（见下）。
  const oversized = [
    "src/navsphere/content/videos.json",
    "src/navsphere/content/resource-metadata.json",
  ];

  it.each(oversized)("%s 实时读：no-store 且不附 next/tags", async (path) => {
    spyConsole();
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      revalidateS: 60,
      tags: ["navhub-hub"],
    });

    await adapter.read(path);
    const init = lastInit(fetchImpl);
    expect(init.next).toBeUndefined();
    expect(init.cache).toBe("no-store");
  });

  it("小文件不受豁免影响（site.json 继续吃 60s 缓存 —— ISR 用的就是这一层）", async () => {
    spyConsole();
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });

    await adapter.read("src/navsphere/content/site.json");
    expect(lastInit(fetchImpl).next).toEqual({ revalidate: 60, tags: ["storage:src/navsphere/content/site.json"] });
  });

  it("豁免只在读侧：写大文档仍是 PUT，不带缓存选项也不带 no-store 之外的花样", async () => {
    spyConsole();
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });

    await adapter.write("src/navsphere/content/navigation.json", "{}", "msg");
    const init = lastInit(fetchImpl);
    expect(init.next).toBeUndefined();
    expect(init.method).toBe("PUT");
  });
});

describe("navigation 快照进 Data Cache（2026-11-11 移出豁免）", () => {
  /** 取最近一次 fetch 的 init（含 next 扩展字段） */
  function lastInit(fetchImpl: ReturnType<typeof vi.fn>): RequestInit & { next?: { revalidate?: number; tags: string[] } } {
    return fetchImpl.mock.calls.at(-1)?.[1] as RequestInit & { next?: { revalidate?: number; tags: string[] } };
  }

  // 首页是 ISR（revalidate=60）：渲染树里的 no-store fetch 会让运行时再生成
  // 抛 `Page changed from static to dynamic at runtime`，整页冻结在构建期
  // 快照上（简报条、导航更新都刷不出来）。navigation 读必须与 site.json
  // 同路：next.revalidate + 双标签，写侧 revalidateTag 保证保存即失效。
  it.each([
    "src/navsphere/content/navigation.json",
    "src/navsphere/content/navigation-default.json",
  ])("%s 走 Data Cache：附 next.revalidate 与双标签，不带 no-store", async (path) => {
    spyConsole();
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ navigationItems: [] }));
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      revalidateS: 60,
      tags: ["navhub-hub"],
    });

    await adapter.read(path);
    const init = lastInit(fetchImpl);
    expect(init.cache).toBeUndefined();
    expect(init.next).toEqual({ revalidate: 60, tags: ["navhub-hub", `storage:${path}`] });
  });

  it("体积逼近 2MB 上限（≥1.5MB）时打预警日志，小体积不打", async () => {
    const { warn } = spyConsole();
    const big = { navigationItems: [{ pad: "x".repeat(1_600_000) }] };
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(big));
    const adapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });

    await adapter.read("src/navsphere/content/navigation.json");
    expect(warn.mock.calls.some((args) => String(args[0]).includes("接近 Next Data Cache 单条目 2MB 上限"))).toBe(true);

    warn.mockClear();
    const smallFetch = vi.fn().mockResolvedValue(jsonResponse({ navigationItems: [] }));
    const smallAdapter = createHttpAdapter({ baseUrl: BASE, fetchImpl: smallFetch as unknown as typeof fetch });
    await smallAdapter.read("src/navsphere/content/navigation.json");
    expect(warn.mock.calls.some((args) => String(args[0]).includes("2MB"))).toBe(false);
  });
});

describe("静态/ISR 渲染上下文里的 dynamic-usage 错误（2026-12-05 E2E 空库分类不渲染）", () => {
  /** 取第 n 次 fetch 的 init（含 next 扩展字段） */
  function initAt(fetchImpl: ReturnType<typeof vi.fn>, index: number): RequestInit & { next?: { revalidate?: number; tags: string[] } } {
    return fetchImpl.mock.calls.at(index)?.[1] as RequestInit & { next?: { revalidate?: number; tags: string[] } };
  }

  // Next 在静态/ISR 路由的运行时再生成里遇到 no-store fetch，会在真正发请求
  // 之前抛 dynamic-usage 错误（中枢其实活着、请求根本没出去），且已记录
  // 动态 bailout——事后 catch 再改缓存重试，渲染收尾仍会被重抛、整页冻结。
  // 旧实现把「fetch 自身抛出」一律当连接级故障：跳闸熔断 + 回退构建期
  // 基线。E2E prod 栈把 NAVHUB_STORAGE_REVALIDATE_S 设为 0 后，首页每次
  // 再生成都撞上它，播种的分类永远读不到、页面恒 degraded
  // （AC-3.2/3.3 必败）。修复口径：① 可缓存读在 revalidateS=0 时首发即
  // 用 1 秒 Data Cache（带失效标签），根本不触发 bailout；② 仍会撞上
  // dynamic-usage 的真 no-store 读（豁免大文档 / version）按非连接故障
  // 处理：unreachable=false、不跳闸。
  const dynamicUsageError = () =>
    new Error(
      "Dynamic server usage: Route / couldn't be rendered statically because it used `revalidate: 0 fetch http://127.0.0.1:8910/api/storage?path=src%2Fnavsphere%2Fcontent%2Fnavigation-index.json`",
    );

  it("revalidateS=0 的可缓存读首发即 1 秒缓存：静态路由可再生成、播种分类可渲染", async () => {
    const { warn } = spyConsole();
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      revalidateS: 0,
      tags: ["navhub-hub"],
    });

    await expect(
      adapter.read("src/navsphere/content/navigation-index.json"),
    ).resolves.toEqual({ ok: true });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(initAt(fetchImpl, 0).cache).toBeUndefined();
    expect(initAt(fetchImpl, 0).next).toEqual({
      revalidate: 1,
      tags: ["navhub-hub", "storage:src/navsphere/content/navigation-index.json"],
    });
    expect(warn.mock.calls.some((args) => String(args[0]).includes("中枢不可达"))).toBe(false);
  });

  it("可缓存读仍撞上 dynamic-usage：unreachable=false、不跳闸（不误报中枢不可达）", async () => {
    const { warn } = spyConsole();
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(dynamicUsageError())
      .mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      revalidateS: 0,
    });

    await expect(
      adapter.read("src/navsphere/content/navigation-index.json"),
    ).rejects.toMatchObject({ unreachable: false });
    expect(warn.mock.calls.some((args) => String(args[0]).includes("中枢不可达"))).toBe(false);

    await expect(adapter.read("site.json")).resolves.toEqual({ ok: true });
  });

  it("豁免大文档的读撞上 dynamic-usage：不重试缓存读、unreachable=false、不跳闸", async () => {
    const { warn } = spyConsole();
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(dynamicUsageError())
      .mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      revalidateS: 0,
    });

    await expect(adapter.read("src/navsphere/content/videos.json")).rejects.toMatchObject({
      unreachable: false,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.some((args) => String(args[0]).includes("中枢不可达"))).toBe(false);

    // 熔断器没有跳闸：下一次读照常发连接并成功
    await expect(adapter.read("site.json")).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("version 读（noStore）撞上 dynamic-usage：不吃缓存重试、unreachable=false、不跳闸", async () => {
    spyConsole();
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(dynamicUsageError())
      .mockResolvedValue(jsonResponse({ ok: true }));
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      revalidateS: 0,
    });

    await expect(adapter.version!("site.json")).rejects.toMatchObject({ unreachable: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await expect(adapter.read("site.json")).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("Data Cache 读有界等待（中枢黑洞不绑架首页 TTFB）", () => {
  it("缓存读 fetch 永不结算时按 timeoutMs 抛连接级错误并跳闸", async () => {
    spyConsole();
    // 中枢黑洞：连接建立但永不回包。缓存读不带 AbortSignal，
    // 没有 race 有界等待时 read 会无限挂住。
    const fetchImpl = vi.fn().mockImplementation(() => new Promise<Response>(() => {}));
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 20,
      revalidateS: 60,
    });
    await expect(adapter.read("site.json")).rejects.toThrowError(StorageError);
    // 超时走连接级故障分类：冷静期内第二次读快速失败、不再发连接。
    await expect(adapter.read("site.json")).rejects.toThrowError(StorageError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("响应体读取有界等待（头回了、体流停滞不无限挂）", () => {
  /** 响应头立即到达、体流按给定实现走的假 Response */
  function stalledBodyResponse(text: () => Promise<string>) {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const res = {
      ok: true,
      status: 200,
      text,
      body: { cancel },
    } as unknown as Response;
    return { res, cancel };
  }

  it("text() 永不结算时按 timeoutMs 抛连接级错误、跳闸并取消体流", async () => {
    const { warn } = spyConsole();
    const { res, cancel } = stalledBodyResponse(() => new Promise<string>(() => {}));
    const fetchImpl = vi.fn().mockResolvedValue(res);
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 20,
    });

    await expect(adapter.read("site.json")).rejects.toMatchObject({
      name: "StorageError",
      unreachable: true,
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    // 已跳闸：冷静期内第二次读快速失败、不再发连接（停滞不复位熔断）。
    await expect(adapter.read("site.json")).rejects.toMatchObject({ unreachable: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("超时是头+体的总预算：头耗掉大半后，体再慢即超时（不叠加第二份预算）", async () => {
    spyConsole();
    const { res } = stalledBodyResponse(
      () => new Promise<string>((resolve) => setTimeout(() => resolve('{"ok":true}'), 30)),
    );
    const fetchImpl = vi
      .fn()
      .mockImplementation(
        () => new Promise<Response>((resolve) => setTimeout(() => resolve(res), 30)),
      );
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 40,
    });

    // 头 30ms + 体 30ms：各自都小于 40ms，合计 60ms 超总预算。
    await expect(adapter.read("site.json")).rejects.toMatchObject({ unreachable: true });
  });

  it("体慢但未超总预算时照常成功", async () => {
    const { warn } = spyConsole();
    const { res } = stalledBodyResponse(
      () => new Promise<string>((resolve) => setTimeout(() => resolve('{"ok":true}'), 5)),
    );
    const fetchImpl = vi.fn().mockResolvedValue(res);
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 100,
    });

    await expect(adapter.read("site.json")).resolves.toEqual({ ok: true });
    expect(warn).not.toHaveBeenCalled();
  });

  it("读体抛错（非超时）仍是中枢活着但出错：unreachable=false、不跳闸", async () => {
    const { warn } = spyConsole();
    const { res } = stalledBodyResponse(() => Promise.reject(new Error("stream reset")));
    const fetchImpl = vi.fn().mockResolvedValue(res);
    const adapter = createHttpAdapter({
      baseUrl: BASE,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 100,
    });

    await expect(adapter.read("site.json")).rejects.toMatchObject({
      name: "StorageError",
      unreachable: false,
    });
    await expect(adapter.read("site.json")).rejects.toThrow(/读取中枢响应体失败/);
    // 两次都真发了请求：非超时读体错误不触发熔断。
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(warn).not.toHaveBeenCalled();
  });
});

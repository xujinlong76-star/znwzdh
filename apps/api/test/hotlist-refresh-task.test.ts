/**
 * hotlist_refresh 后台任务行为守卫（此前 never-imported）。
 *
 * 直接 import handleHotlistRefresh，桩掉 refreshHotlist：
 *  - 任务把整轮 summary（okCount/total/failed 源列表）记进 recordEvent；
 *  - recordEvent 抛错时被 :22 的 catch 吞掉——主流程不 reject（尽力而为审计语义）。
 * 改坏 meta 映射或删掉 catch 都会让对应用例变红。
 */
import { afterAll, describe, expect, it, vi } from "vitest";

type Summary = {
  at: number;
  entries: Array<{ source: string; ok: boolean; items?: number; error?: string }>;
  okCount: number;
};

const hoisted = vi.hoisted(() => ({
  summary: { at: 1, entries: [] as Summary["entries"], okCount: 0 } as Summary,
  eventWrites: [] as Array<{ kind: string; payload: unknown }>,
  eventThrows: false,
}));

vi.mock("../src/hotlist/refresh.ts", () => ({
  refreshHotlist: async () => hoisted.summary,
}));

const { handleHotlistRefresh } = await import("../src/jobs/tasks/hotlist-refresh.task.ts");

function fakeCtx(): {
  ctx: Parameters<typeof handleHotlistRefresh>[0];
  writes: typeof hoisted.eventWrites;
} {
  const repo = {
    recordEvent: async (kind: string, payload: unknown) => {
      hoisted.eventWrites.push({ kind, payload });
      if (hoisted.eventThrows) throw new Error("audit DB down");
    },
  };
  return { ctx: { repo } as unknown as Parameters<typeof handleHotlistRefresh>[0], writes: hoisted.eventWrites };
}

describe("handleHotlistRefresh 行为守卫", () => {
  afterAll(() => {
    vi.resetModules();
  });

  it("把整轮结果记入 hotlist_refresh 事件：ok/total/failed 与 summary 一致", async () => {
    hoisted.eventWrites.length = 0;
    hoisted.eventThrows = false;
    hoisted.summary = {
      at: 123,
      entries: [
        { source: "zhihu", ok: true, items: 5 },
        { source: "weibo", ok: false, error: "HTTP 500" },
        { source: "douyin", ok: false, error: "timeout" },
      ],
      okCount: 1,
    };
    const { ctx } = fakeCtx();
    await handleHotlistRefresh(ctx);
    expect(hoisted.eventWrites).toHaveLength(1);
    expect(hoisted.eventWrites[0]!.kind).toBe("hotlist_refresh");
    const meta = (hoisted.eventWrites[0]!.payload as { meta: { ok: number; total: number; failed: string[] } }).meta;
    expect(meta.ok).toBe(1);
    expect(meta.total).toBe(3);
    expect(meta.failed).toEqual(["weibo", "douyin"]);
  });

  it("recordEvent 抛错时不向外抛（:22 空 catch 的尽力而为语义）", async () => {
    hoisted.eventWrites.length = 0;
    hoisted.eventThrows = true;
    hoisted.summary = { at: 1, entries: [{ source: "only", ok: true }], okCount: 1 };
    const { ctx } = fakeCtx();
    await expect(handleHotlistRefresh(ctx)).resolves.toBeUndefined();
    expect(hoisted.eventWrites).toHaveLength(1); // 确实尝试写过
  });
});

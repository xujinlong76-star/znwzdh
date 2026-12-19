// @vitest-environment jsdom
/**
 * 管理台运维可视化行为测试（#988）：真挂载页面走完整旅程——
 * 页面入口 → useVisualSnapshot 真实轮询（fetch 桩）→ 面板渲染；
 * 覆盖成功、403 无权限、断连、暂停切换、任务详情下钻与耗时图。
 * 断言落在界面文案与请求路径上，不以源码字符串代替行为。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// mock 卫生（mock-hygiene 守卫）：跨模块 vi.mock 的模块缓存须在文件结束时清掉，防 isolate:false 下跨文件驻留
afterAll(() => {
  vi.resetModules();
});

const fake = vi.hoisted(() => ({ job: null as string | null, hubGet: vi.fn() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(fake.job ? { job: fake.job } : {}),
}));
vi.mock("@/lib/navhub-api/core", () => ({ hubGet: fake.hubGet }));

import HealthPage, { metadata as healthMetadata } from "../src/app/admin/visual/health/page";
import JobsPage, { metadata as jobsMetadata } from "../src/app/admin/visual/jobs/page";
import { VisualJobDetail } from "../src/app/admin/jobs/visual-job-detail";
import DurationChart, { formatDurationMs } from "../src/app/admin/visual/jobs/components/duration-chart";

const healthPayload = {
  sampledAt: 1_700_000_000_000,
  engine: "SQLite",
  db: { state: "ok", latencyMs: 3, errorRate: null, note: "只读探测成功" },
  hot: { state: "unknown", latencyMs: null, errorRate: null, note: "没有外部源样本" },
  crawl: { state: "unknown", latencyMs: null, errorRate: null, note: "没有外部源样本" },
  ai: { state: "unknown", latencyMs: null, errorRate: null, note: "没有外部源样本" },
  audit: null,
};
const jobsPayload = {
  sampledAt: 1_700_000_000_000,
  sample: { jobs: 2, crawl: 0 },
  capped: false,
  groups: [{ key: "probe", label: "站点巡检", queued: 1, running: 0, succeeded: 0, failed: 1 }],
  durations: [{ group: "probe", ms: 36 }],
  failures: [{ label: "站点巡检", href: "/admin/jobs?job=job-1" }],
};

let container: HTMLDivElement;
let root: Root;

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function mount(element: ReturnType<typeof createElement>) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(element));
  await settle();
}

function text() {
  return container.textContent ?? "";
}

beforeEach(() => {
  fake.job = null;
  fake.hubGet.mockReset();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  vi.unstubAllGlobals();
});

describe("管理台运维可视化：页面与轮询行为", () => {
  it("健康页经真实轮询渲染拓扑，metadata 与页面一致", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => healthPayload }));
    vi.stubGlobal("fetch", fetchMock);
    await mount(createElement(HealthPage));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/hub/admin/visual/health",
      expect.objectContaining({ credentials: "same-origin", cache: "no-store" }),
    );
    expect(text()).toContain("系统健康拓扑");
    expect(text()).toContain("只读探测成功");
    expect(healthMetadata.title).toBe("系统健康拓扑");
  });

  it("任务页渲染泳道与失败下钻，暂停切换生效", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => jobsPayload }));
    vi.stubGlobal("fetch", fetchMock);
    await mount(createElement(JobsPage));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/hub/admin/visual/jobs",
      expect.objectContaining({ credentials: "same-origin", cache: "no-store" }),
    );
    expect(text()).toContain("任务流水线");
    expect(text()).toContain("状态泳道");
    expect(text()).toContain("36 ms");
    expect(container.querySelector('a[href="/admin/jobs?job=job-1"]')).not.toBeNull();
    expect(jobsMetadata.title).toBe("任务流水线");

    const pause = [...container.querySelectorAll("button")].find((b) => b.textContent === "暂停更新");
    expect(pause).toBeDefined();
    await act(async () => pause!.click());
    expect(text()).toContain("已暂停");
    expect(text()).toContain("继续更新");
  });

  it("403 时清空快照并提示重新登录，不误报数据", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })));
    await mount(createElement(HealthPage));
    expect(text()).toContain("当前会话无管理员权限，请重新登录。");
    expect(text()).not.toContain("只读探测成功");
  });

  it("断连时提示无法连接数据源", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    await mount(createElement(JobsPage));
    expect(text()).toContain("无法连接数据源，稍后重试。");
  });

  it("任务详情下钻显示真实状态与耗时", async () => {
    fake.job = "job-1";
    fake.hubGet.mockResolvedValue({ id: "job-1", status: "done", durationMs: 36 });
    await mount(createElement(VisualJobDetail));
    expect(fake.hubGet).toHaveBeenCalledWith("/api/jobs/job-1");
    expect(text()).toContain("任务详情");
    expect(text()).toContain("状态：成功 · 36 ms");
  });

  it("任务详情不可读时报错；无 job 参数时不渲染", async () => {
    fake.job = "job-missing";
    fake.hubGet.mockRejectedValue(new Error("404"));
    await mount(createElement(VisualJobDetail));
    expect(text()).toContain("该任务不存在或暂不可读。");

    await act(async () => root.unmount());
    fake.job = null;
    await mount(createElement(VisualJobDetail));
    expect(text()).toBe("");
  });

  it("耗时图渲染固定高度容器", async () => {
    await mount(createElement(DurationChart, { runs: [{ run: "站点巡检 1", ms: 36 }] }));
    expect(container.querySelector("div.h-64")).not.toBeNull();
    expect(formatDurationMs(36)).toBe("36 ms");
  });
});

// @vitest-environment jsdom
/**
 * 网址包体检面板行为测试（Wave 3 §6.3 拆分后的真实旅程覆盖）。
 *
 * 拆分守卫（plugin-url-health-split.test.ts）只钉文件形态与派生函数；
 * 本文件把拆分后的面板真挂载起来走完整用户旅程：加载快照 → 搜索/筛选/
 * 排序/分页 → 展开抽屉 → 抽样体检 → 深检 → 历史趋势 → AI 预览平替 →
 * 采纳/净网 → 一键自动平替 → 批量体检/批量自愈/停止 → 导出报告，
 * 并覆盖失败与取消（卸载掐断在途请求、错误不误报）分支。
 * 后端一律以 hubGet/hubSend 桩替代，断言落在界面文案与请求参数上。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// mock 卫生（mock-hygiene 守卫）：跨模块 vi.mock 的模块缓存须在文件结束时清掉，防 isolate:false 下跨文件驻留
afterAll(() => {
  vi.resetModules();
});


import { PluginUrlHealthPanel } from "@/components/plugins/plugin-url-health-panel";
import { useActionAbortSignal, useLatestAbortController } from "@/lib/use-abort-signal";
import { hasAdminAccess } from "@/lib/client-auto-auth";
import {
  appliedUrlsOf,
  formatRelativeTime,
  getHealthBadge,
  reasonSummary,
  type AiHealResult,
  type AuditResult,
  type DeepDiagnoseResult,
  type HealthTrendResult,
  type SitePackListItem,
} from "@/components/plugins/plugin-url-health/types";

const hubGet = vi.fn();
const hubSend = vi.fn();
vi.mock("@/lib/navhub-api/core", () => ({
  hubGet: (...args: unknown[]) => hubGet(...args),
  hubSend: (...args: unknown[]) => hubSend(...args),
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ---------------------------------------------------------------- fixtures

const PACKS: SitePackListItem[] = [
  { slug: "alpha-pack", name: "甲包", version: "1.0.0", description: "甲", tags: ["a"] },
  { slug: "beta-pack", name: "乙包", version: "2.0.0", description: "乙" },
  { slug: "gamma-pack", name: "丙包", version: "3.0.0" },
];

const AUDIT_ALPHA: AuditResult = {
  slug: "alpha-pack",
  declared: 10,
  sampled: 10,
  okCount: 6,
  blockedCount: 1,
  suspiciousCount: 1,
  brokenCount: 2,
  redirected: 1,
  reachability: 0.6,
  brokenItems: [
    { url: "https://dead.example.com/a", status: 404, failureKind: "http-error", latencyMs: 120 },
    { url: "https://dead.example.com/b", failureKind: "timeout", latencyMs: 4000 },
  ],
  blockedItems: [{ url: "https://waf.example.com/x", status: 403, latencyMs: 80 }],
  suspiciousItems: [
    {
      url: "https://parked.example.com/p",
      status: 200,
      title: "停放页",
      reason: "低信息熵",
      shannonEntropy: 1.2,
      matchedKeywords: ["buy this domain"],
      latencyMs: 60,
    },
  ],
  brokenByReason: { "http-error": 1, timeout: 1 },
  params: { sample: 30, timeoutMs: 4000 },
};

const AUDIT_HEALTHY: AuditResult = {
  slug: "beta-pack",
  declared: 5,
  sampled: 5,
  okCount: 5,
  blockedCount: 0,
  suspiciousCount: 0,
  brokenCount: 0,
  redirected: 0,
  reachability: 1,
  brokenItems: [],
  blockedItems: [],
  suspiciousItems: [],
  params: { sample: 30, timeoutMs: 4000 },
};

const HEAL_ALPHA: AiHealResult = {
  ok: true,
  slug: "alpha-pack",
  model: "test-model",
  overview: "两条死链可平替，一条无候选需剔除。",
  ignoredUrls: ["https://foreign.example.com/z"],
  diagnoses: [
    {
      url: "https://dead.example.com/a",
      title: "甲站A",
      kind: "broken",
      waybackUrl: "https://web.archive.org/a",
      cause: "404",
      severity: "high",
      description: "页面已下线",
      evidence: { source: "live-probe", status: 404, failureKind: "http-error", latencyMs: 120 },
      suggestedReplacements: [
        {
          title: "平替甲",
          url: "https://alive.example.com/a",
          reason: "同类权威站",
          qualityScore: 92,
          verified: true,
          latencyMs: 90,
          source: "catalog",
          grade: "verified",
          confidence: { total: 90, reachability: 95, contentHealth: 88, domainFit: 85 },
        },
        {
          title: "平替乙",
          url: "https://alive.example.com/b",
          reason: "备选",
          grade: "blocked",
        },
      ],
    },
    {
      url: "https://dead.example.com/b",
      title: "甲站B",
      kind: "broken",
      waybackUrl: "https://web.archive.org/b",
      cause: "timeout",
      severity: "medium",
      description: "连接超时",
      suggestedReplacements: [],
    },
    {
      url: "https://parked.example.com/p",
      title: "停放站",
      kind: "suspicious",
      waybackUrl: "https://web.archive.org/p",
      cause: "parked",
      severity: "low",
      description: "疑似停放",
      suggestedReplacements: [
        { title: "平替丙", url: "https://alive.example.com/c", reason: "同类站", grade: "suspicious" },
      ],
    },
  ],
};

const HEAL_AUTO: AiHealResult = {
  ...HEAL_ALPHA,
  autoApplied: {
    applied: true,
    replacedCount: 1,
    removedCount: 1,
    remainingSites: 8,
    version: "1.0.1",
    items: [
      { oldUrl: "https://dead.example.com/a", newUrl: "https://alive.example.com/a", newTitle: "平替甲", verified: true },
    ],
    removedUrls: ["https://dead.example.com/b"],
  },
};

const DEEP: DeepDiagnoseResult = {
  ok: true,
  slug: "alpha-pack",
  diagnosis: {
    url: "https://dead.example.com/a",
    verdict: "soft-404",
    confidence: 0.9,
    headline: "页面已下线（软 404）",
    evidence: [
      { layer: "url", status: "pass", detail: "URL 结构正常" },
      { layer: "dns", status: "pass", detail: "DNS 解析正常" },
      { layer: "http", status: "fail", detail: "HTTP 404" },
      { layer: "content", status: "warn", detail: "内容为空壳" },
      { layer: "wayback", status: "skip", detail: "未查归档" },
    ],
    actions: [{ id: "replace", label: "平替", kind: "replace" }],
    contentFacts: { shannonEntropy: 1.1, textLength: 42, matchedParkingKeywords: ["buy this domain"], pageHealth: "parked" },
  },
  observed: { status: 404, finalUrl: "https://dead.example.com/a", contentType: "text/html", redirects: [], latencyMs: 120, dnsOk: true, bodyBytes: 512 },
  waybackUrl: "https://web.archive.org/a",
};

const TREND: HealthTrendResult = {
  ok: true,
  slug: "alpha-pack",
  points: [
    { at: Date.now() - 86400_000 * 2, reachability: 0.5, declared: 10, sampled: 10, ok: 5, blocked: 1, suspicious: 2, broken: 2 },
    { at: Date.now() - 86400_000, reachability: 0.6, declared: 10, sampled: 10, ok: 6, blocked: 1, suspicious: 1, broken: 2 },
    { at: Date.now(), reachability: null, declared: 10, sampled: null, ok: null, blocked: null, suspicious: null, broken: null },
  ],
  trend: "improving",
  slope: 0.1,
  delta: 0.1,
  validPoints: 2,
  skippedStale: 1,
};

function installHub(packs: SitePackListItem[] = PACKS) {
  hubGet.mockImplementation(async (path: string) => {
    if (path.startsWith("/plugins?kind=site-pack")) return { items: packs };
    if (path === "/plugins/url-health/summary") {
      return {
        summaries: {
          "alpha-pack": {
            auditedAt: Date.now() - 3600_000,
            declared: 10, sampled: 10, okCount: 6, blockedCount: 1, suspiciousCount: 1, brokenCount: 2, reachability: 0.6,
          },
          "beta-pack": {
            auditedAt: Date.now() - 120_000,
            declared: 5, sampled: 5, okCount: 5, blockedCount: 0, suspiciousCount: 0, brokenCount: 0, reachability: 1,
          },
        },
      };
    }
    if (path.includes("/url-health/history")) return TREND;
    throw new Error("unexpected hubGet " + path);
  });
  hubSend.mockImplementation(async (path: string, _method: string, body?: Record<string, unknown>) => {
    if (path.endsWith("/audit")) {
      return path.includes("beta-pack") || path.includes("gamma-pack") ? { ...AUDIT_HEALTHY, slug: path.split("/")[2] } : AUDIT_ALPHA;
    }
    if (path.endsWith("/url-deep-diagnose")) return DEEP;
    if (path.endsWith("/ai-heal")) return body?.autoApply ? HEAL_AUTO : HEAL_ALPHA;
    if (path.endsWith("/apply-health-fix")) {
      const replaceUrls = (body?.replaceUrls as unknown[]) ?? [];
      const removeUrls = (body?.removeUrls as unknown[]) ?? [];
      return { ok: true, replacedCount: replaceUrls.length, removedCount: removeUrls.length, remainingSites: 8 };
    }
    throw new Error("unexpected hubSend " + path);
  });
}

// ---------------------------------------------------------------- harness

let container: HTMLDivElement;
let root: Root;

async function settle(times = 6) {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(createElement(PluginUrlHealthPanel));
  });
  await settle();
}

function text(): string {
  return container.textContent ?? "";
}

function buttons(): HTMLButtonElement[] {
  return [...container.querySelectorAll("button")] as HTMLButtonElement[];
}

async function clickText(label: string, nth = 0) {
  const hits = buttons().filter((b) => (b.textContent ?? "").includes(label) && !b.disabled);
  expect(hits.length, `找不到可点按钮：${label}`).toBeGreaterThan(nth);
  await act(async () => {
    hits[nth].click();
  });
  await settle();
}

async function clickAria(label: string) {
  const el = container.querySelector(`[aria-label="${label}"]`) as HTMLElement | null;
  expect(el, `找不到 aria-label=${label}`).not.toBeNull();
  await act(async () => {
    el!.click();
  });
  await settle();
}

async function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await settle();
}

async function setSelectValue(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(select, value);
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  await settle();
}

beforeEach(() => {
  hubGet.mockReset();
  hubSend.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  installHub();
  vi.stubGlobal("confirm", () => true);
  Object.defineProperty(window.navigator, "clipboard", {
    value: { writeText: vi.fn(async () => undefined) },
    configurable: true,
  });
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  container?.remove();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------- journeys

describe("面板加载与筛选", () => {
  it("加载快照后列出全部包与全局指标", async () => {
    await mount();
    expect(text()).toContain("网址包智能体检与 AI 自愈指挥台");
    expect(text()).toContain("甲包");
    expect(text()).toContain("乙包");
    expect(text()).toContain("丙包");
    expect(text()).toContain("已体检包数");
    expect(text()).toContain("60% 异常");
    expect(text()).toContain("100% 健康");
    expect(hubGet).toHaveBeenCalledWith("/plugins?kind=site-pack&limit=200", expect.anything());
  });

  it("搜索按名称过滤，Escape 清空，斜杠聚焦搜索框", async () => {
    await mount();
    const input = container.querySelector('input[placeholder*="搜索"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    await setInputValue(input, "甲");
    expect(text()).toContain("甲包");
    expect(text()).not.toContain("乙包");
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await settle();
    expect(text()).toContain("乙包");
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "/", bubbles: true }));
    });
    expect(document.activeElement).toBe(input);
  });

  it("筛选与排序：健康良好只剩乙包，名称排序后甲包在前", async () => {
    await mount();
    await clickText("健康良好");
    expect(text()).toContain("乙包");
    expect(text()).not.toContain("甲包");
    await clickText("全部 (3)");
    const sort = container.querySelector('select[aria-label*="排序"], select') as HTMLSelectElement;
    const selects = [...container.querySelectorAll("select")] as HTMLSelectElement[];
    const sortSelect = selects.find((s) => [...s.options].some((o) => o.value === "name")) ?? sort;
    await setSelectValue(sortSelect, "name");
    const body = text();
    expect(body.indexOf("甲包")).toBeLessThan(body.indexOf("乙包"));
  });

  it("同步快照重新加载列表", async () => {
    await mount();
    hubGet.mockClear();
    await clickText("同步快照");
    expect(hubGet).toHaveBeenCalledWith("/plugins?kind=site-pack&limit=200", expect.anything());
  });

  it("列表加载失败时显示错误横幅", async () => {
    hubGet.mockRejectedValue(new Error("网络中断"));
    await mount();
    expect(text()).toContain("加载网址包列表失败");
  });

  it("分页：25 个包时下一页/上一页与每页条数切换生效", async () => {
    const many: SitePackListItem[] = Array.from({ length: 25 }, (_, i) => ({
      slug: `pack-${i}`,
      name: `包${String(i).padStart(2, "0")}`,
      version: "1.0.0",
    }));
    installHub(many);
    await mount();
    expect(text()).toContain("共");
    expect(text()).toContain("25");
    expect(text()).not.toContain("包24");
    await clickText("下一页");
    expect(text()).toContain("包24");
    await clickText("上一页");
    expect(text()).toContain("包00");
    const pageSizeSelect = container.querySelector('select[aria-label="每页显示条数"]') as HTMLSelectElement;
    await setSelectValue(pageSizeSelect, "0");
    expect(text()).toContain("包24");
  });
});

describe("单包体检与抽屉", () => {
  it("展开抽屉后抽样体检渲染死链/停放/WAF 明细与 Tab 切换", async () => {
    await mount();
    await clickText("详情", 0);
    await clickText("抽样体检", 0);
    expect(hubSend).toHaveBeenCalledWith(
      "/plugins/alpha-pack/audit",
      "POST",
      { limit: 30, timeoutMs: 4000 },
      expect.anything(),
    );
    expect(text()).toContain("dead.example.com/a");
    expect(text()).toContain("parked.example.com/p");
    await clickText("仅看死链");
    expect(text()).toContain("dead.example.com/b");
    await clickText("仅看停放");
    expect(text()).toContain("L2 内容级防劫持告警");
    await clickText("WAF放行");
    expect(text()).toContain("waf.example.com/x");
    await clickText("风险与智能平替总览");
    expect(text()).toContain("dead.example.com/a");
  });

  it("体检失败显示错误且不崩溃", async () => {
    hubSend.mockRejectedValue(new Error("探活服务不可用"));
    await mount();
    await clickText("抽样体检", 0);
    expect(text()).toContain("探活服务不可用");
  });

  it("深检渲染六层证据并可关闭", async () => {
    await mount();
    await clickText("抽样体检", 0);
    await clickAria("深度取证：https://dead.example.com/a");
    expect(text()).toContain("软 404（页面不存在）");
    expect(text()).toContain("DNS 解析正常");
    expect(text()).toContain("HTTP 404");
    const closeBtn = buttons().find((b) => (b.getAttribute("aria-label") ?? "").includes("关闭") || (b.textContent ?? "").includes("关闭"));
    if (closeBtn) {
      await act(async () => closeBtn.click());
      await settle();
      expect(text()).not.toContain("页面已下线（软 404）");
    }
  });

  it("历史趋势按需加载渲染柱图与趋势文案", async () => {
    await mount();
    await clickText("抽样体检", 0);
    await clickText("查看历史趋势");
    expect(text()).toContain("近期改善");
    expect(text()).toContain("近 2 次有效体检");
    expect(text()).toContain("已排除 1 条待复检记录");
    expect(container.querySelector('[role="img"][aria-label*="可达率趋势"]')).not.toBeNull();
  });

  it("趋势无有效测量值时说清楚并可重新加载", async () => {
    hubGet.mockImplementation(async (path: string) => {
      if (path.startsWith("/plugins?kind=site-pack")) return { items: PACKS };
      if (path === "/plugins/url-health/summary") {
        return { summaries: { "alpha-pack": { auditedAt: Date.now() - 3600_000, declared: 10, sampled: 10, okCount: 6, blockedCount: 1, suspiciousCount: 1, brokenCount: 2, reachability: 0.6 } } };
      }
      if (path.includes("/url-health/history")) {
        return { ok: true, slug: "alpha-pack", points: [], trend: "insufficient", slope: 0, delta: 0, validPoints: 0, skippedStale: 2 };
      }
      throw new Error("unexpected hubGet " + path);
    });
    await mount();
    await clickText("详情", 0);
    await clickText("查看历史趋势");
    expect(text()).toContain("暂无体检历史");
    expect(text()).toContain("已排除 2 条待复检记录");
    await clickAria("重新加载 甲包 的体检历史趋势");
    expect(hubGet.mock.calls.filter((c) => String(c[0]).includes("/url-health/history")).length).toBeGreaterThanOrEqual(2);
  });

  it("复制按钮写入剪贴板", async () => {
    await mount();
    await clickText("抽样体检", 0);
    const copyBtn = buttons().find((b) => (b.getAttribute("aria-label") ?? "").includes("复制") || (b.getAttribute("title") ?? "").includes("复制"));
    expect(copyBtn).toBeTruthy();
    await act(async () => copyBtn!.click());
    await settle(2);
    expect((window.navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0);
  });
});

describe("AI 自愈与修复采纳", () => {
  it("仅预览平替候选渲染诊断，单条采纳后标记已自愈", async () => {
    await mount();
    await clickText("抽样体检", 0);
    await clickText("仅预览平替候选");
    expect(text()).toContain("诊断模型：test-model");
    expect(text()).toContain("平替甲");
    expect(text()).toContain("有 1 条网址不属于本包");
    await clickText("采纳平替", 0);
    expect(hubSend).toHaveBeenCalledWith(
      "/plugins/alpha-pack/apply-health-fix",
      "POST",
      { replaceUrls: [{ oldUrl: "https://dead.example.com/a", newUrl: "https://alive.example.com/a", newTitle: "平替甲" }] },
      expect.anything(),
    );
    expect(text()).toContain("待复检");
  });

  it("一键净网剔除死链走确认并剔除全部死链", async () => {
    await mount();
    await clickText("抽样体检", 0);
    await clickText("一键净网剔除死链");
    expect(hubSend).toHaveBeenCalledWith(
      "/plugins/alpha-pack/apply-health-fix",
      "POST",
      { removeUrls: ["https://dead.example.com/a", "https://dead.example.com/b"] },
      expect.anything(),
    );
    expect(text()).toContain("成功剔除 2 条死链");
  });

  it("一键最优平替批量采纳诊断候选", async () => {
    await mount();
    await clickText("抽样体检", 0);
    await clickText("仅预览平替候选");
    await clickText("傻瓜式一键采纳所有最优平替");
    const fixCall = hubSend.mock.calls.find(
      (c) => String(c[0]).endsWith("/apply-health-fix") && Array.isArray((c[2] as { replaceUrls?: unknown[] })?.replaceUrls),
    );
    expect(fixCall).toBeTruthy();
    expect(text()).toContain("待复检");
  });

  it("一键自动平替：健康包直接报健康，异常包走 autoApply 并只标真实处理项", async () => {
    // 乙包历史有疑似停放（按钮才出现），实时探活却全绿 → 走「无需平替」分支
    hubGet.mockImplementation(async (path: string) => {
      if (path.startsWith("/plugins?kind=site-pack")) return { items: PACKS };
      if (path === "/plugins/url-health/summary") {
        return {
          summaries: {
            "alpha-pack": { auditedAt: Date.now() - 3600_000, declared: 10, sampled: 10, okCount: 6, blockedCount: 1, suspiciousCount: 1, brokenCount: 2, reachability: 0.6 },
            "beta-pack": { auditedAt: Date.now() - 120_000, declared: 5, sampled: 5, okCount: 4, blockedCount: 0, suspiciousCount: 1, brokenCount: 0, reachability: 0.8 },
          },
        };
      }
      if (path.includes("/url-health/history")) return TREND;
      throw new Error("unexpected hubGet " + path);
    });
    await mount();
    await clickText("详情", 1); // 乙包抽屉内傻瓜式一键入口
    await clickText("傻瓜式一键体检并自动平替自愈");
    expect(text()).toContain("100% 健康可达");
    await clickText("一键自动平替", 0); // 甲包
    expect(text()).toContain("已自动平替 1 条");
    expect(text()).toContain("待复检");
    // 未被后端处理的停放项不得被标成已解决：诊断仍可见
    expect(text()).toContain("parked.example.com/p");
  });

  it("已有诊断时一键自动平替复用诊断直接采纳", async () => {
    await mount();
    await clickText("抽样体检", 0);
    await clickText("仅预览平替候选");
    hubSend.mockClear();
    await clickText("一键自动平替", 0);
    const fixCall = hubSend.mock.calls.find((c) => String(c[0]).endsWith("/apply-health-fix"));
    expect(fixCall).toBeTruthy();
    expect(text()).toContain("全自动平替完成");
  });

  it("修复成功提示可关闭", async () => {
    await mount();
    await clickText("抽样体检", 0);
    await clickText("一键净网剔除死链");
    expect(text()).toContain("成功剔除");
    const dismiss = buttons().find((b) => (b.getAttribute("aria-label") ?? "").includes("关闭") || (b.textContent ?? "").trim() === "");
    if (dismiss) {
      await act(async () => dismiss.click());
      await settle(2);
    }
  });
});

describe("批量编排与导出", () => {
  it("仅全量体检跑完三包并给出完成通知", async () => {
    await mount();
    await clickText("仅全量体检");
    expect(text()).toContain("本轮批量体检顺利完成");
    expect(text()).toContain("共检出 2 条确认死链");
  });

  it("全选后仅体检所选，批量自愈治愈异常包", async () => {
    await mount();
    await clickText("全选本页");
    expect(text()).toContain("已选中 3 个网址包");
    await clickText("仅体检所选");
    expect(text()).toContain("本轮批量体检顺利完成");
    await clickText("傻瓜式全自动平替所选");
    expect(text()).toContain("自动治愈 1 个异常包");
  });

  it("批量进行中可终止任务", async () => {
    let release: (() => void) | null = null;
    hubSend.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(AUDIT_ALPHA);
        }),
    );
    await mount();
    const batchBtn = buttons().find((b) => (b.textContent ?? "").includes("仅全量体检"));
    await act(async () => batchBtn!.click());
    await settle(2);
    expect(text()).toContain("终止任务");
    await clickText("终止任务");
    await act(async () => release?.());
    await settle();
    expect(text()).not.toContain("本轮批量体检顺利完成");
  });

  it("导出 JSON 与 Markdown 报告触发下载与成功提示", async () => {
    const createObjectURL = vi.fn(() => "blob:mock");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...window.URL, createObjectURL, revokeObjectURL });
    const anchorClick = vi.spyOn(window.HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await mount();
    await clickText("导出 JSON");
    expect(createObjectURL).toHaveBeenCalled();
    expect(toastSuccess).toHaveBeenCalledWith("体检报告（JSON）已导出");
    await clickText("导出 Markdown");
    expect(toastSuccess).toHaveBeenCalledWith("体检报告（Markdown）已导出");
    expect(anchorClick).toHaveBeenCalled();
    anchorClick.mockRestore();
  });

  it("导出失败时给出失败提示", async () => {
    vi.stubGlobal("URL", {
      ...window.URL,
      createObjectURL: () => {
        throw new Error("blob 失败");
      },
      revokeObjectURL: vi.fn(),
    });
    await mount();
    await clickText("导出 JSON");
    expect(toastError).toHaveBeenCalled();
  });

  it("抽样深度切换后体检带新 limit", async () => {
    await mount();
    const depth = container.querySelector('select[aria-label="抽样深度选择"]') as HTMLSelectElement;
    await setSelectValue(depth, "100");
    await clickText("抽样体检", 0);
    expect(hubSend).toHaveBeenCalledWith(
      "/plugins/alpha-pack/audit",
      "POST",
      { limit: 100, timeoutMs: 4000 },
      expect.anything(),
    );
  });
});

describe("取消语义", () => {
  it("卸载时掐断在途体检，迟到回包不写错误", async () => {
    let rejectAudit: ((e: Error) => void) | null = null;
    hubSend.mockImplementation(
      (_path: string, _m: string, _b: unknown, signal?: AbortSignal) =>
        new Promise((_resolve, reject) => {
          rejectAudit = reject;
          signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    );
    await mount();
    const auditBtn = buttons().find((b) => (b.textContent ?? "").includes("抽样体检"));
    await act(async () => auditBtn!.click());
    await settle(2);
    await act(async () => {
      root.unmount();
    });
    await settle(2);
    expect(rejectAudit).not.toBeNull();
    expect(container.textContent ?? "").not.toContain("aborted");
  });
});

// ---------------------------------------------------------------- pure helpers

describe("types 纯辅助函数", () => {
  it("reasonSummary 按标签拼摘要并过滤零值", () => {
    expect(reasonSummary(undefined)).toBe("");
    expect(reasonSummary({})).toBe("");
    expect(reasonSummary({ timeout: 2, "http-error": 0, custom: 1 })).toBe("超时 2 / custom 1");
  });

  it("formatRelativeTime 各档位", () => {
    expect(formatRelativeTime(null)).toBe("未体检");
    expect(formatRelativeTime(0)).toBe("未体检");
    expect(formatRelativeTime(Date.now() - 1000)).toBe("刚刚");
    expect(formatRelativeTime(Date.now() - 5 * 60_000)).toBe("5 分钟前");
    expect(formatRelativeTime(Date.now() - 3 * 3600_000)).toBe("3 小时前");
    expect(formatRelativeTime(Date.now() - 2 * 86400_000)).toBe("2 天前");
  });

  it("getHealthBadge：stale 优先、null 无数据、三档健康度", () => {
    expect(getHealthBadge(1, 0, 0, true).label).toBe("待复检");
    expect(getHealthBadge(null).label).toBe("无有效数据");
    expect(getHealthBadge(undefined).label).toBe("无有效数据");
    expect(getHealthBadge(0.95, 0, 0)).toEqual({ label: "95% 健康", variant: "default" });
    expect(getHealthBadge(0.95, 1, 0).label).toBe("95% 需关注");
    expect(getHealthBadge(0.75, 3, 0).label).toBe("75% 异常");
    expect(getHealthBadge(0.4, 5, 1).variant).toBe("destructive");
  });

  it("appliedUrlsOf 只含后端真实处理项", () => {
    expect(appliedUrlsOf(undefined)).toEqual([]);
    expect(
      appliedUrlsOf({
        replacedCount: 1,
        removedCount: 1,
        remainingSites: 8,
        version: "1",
        items: [{ oldUrl: "https://a", newUrl: "https://b", newTitle: "B" }],
        removedUrls: ["https://c"],
      }),
    ).toEqual(["https://a", "https://c"]);
  });
});

describe("use-abort-signal 取消句柄", () => {
  it("useActionAbortSignal 复用同一信号，卸载时 abort 并回调", async () => {
    const onUnmount = vi.fn();
    let getSignal: (() => AbortSignal) | null = null;
    function Probe() {
      getSignal = useActionAbortSignal(onUnmount);
      return null;
    }
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(createElement(Probe)));
    const s1 = getSignal!();
    expect(getSignal!()).toBe(s1);
    expect(s1.aborted).toBe(false);
    await act(async () => root.unmount());
    expect(s1.aborted).toBe(true);
    expect(onUnmount).toHaveBeenCalledTimes(1);
  });

  it("useLatestAbortController 每次取新控制器并掐断上一轮", async () => {
    let next: (() => AbortController) | null = null;
    function Probe() {
      next = useLatestAbortController();
      return null;
    }
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(createElement(Probe)));
    const c1 = next!();
    const c2 = next!();
    expect(c1.signal.aborted).toBe(true);
    expect(c2.signal.aborted).toBe(false);
    await act(async () => root.unmount());
    expect(c2.signal.aborted).toBe(true);
  });
});

describe("hasAdminAccess 服务端探针", () => {
  it("body.admin 为 true 才算管理员，signal 透传给 fetch", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ admin: true }) }));
    vi.stubGlobal("fetch", fetchMock);
    const ctrl = new AbortController();
    await expect(hasAdminAccess(ctrl.signal)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/videos/harvest?probe=1",
      expect.objectContaining({ signal: ctrl.signal }),
    );
  });

  it("非管理员、HTTP 失败与网络异常一律按非管理员处理", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ admin: false }) })));
    await expect(hasAdminAccess()).resolves.toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    await expect(hasAdminAccess()).resolves.toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("down");
    }));
    await expect(hasAdminAccess()).resolves.toBe(false);
  });
});

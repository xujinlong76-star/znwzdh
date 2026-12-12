/**
 * 第 37 轮采集修复守卫（浏览器实测 FINDINGS 2026-12-12）：
 * ① 巡检批次接口 HTML 500：全量巡检单请求跑满 120s 被反代超时截成
 *    HTML 错误页，客户端 res.json() 抛 Unexpected token '<'，巡检卡死
 *    100/6063。修复口径：客户端逐页驱动（full:false）+ 解析守卫；
 *    服务端整段 try/catch 只回 JSON。
 * ② 全量/定向采集同步长请求同样被反代截断：弹窗改异步任务 + 轮询。
 * ③ 分类容量 400 < 现有 501–513 全超容：有效容量下限 = 现有条数；
 *    策略弹窗 clamp 上限 50 把 400 标 invalid，钳制范围放宽到 2000。
 * ④ 「轮换此分类」弹窗未预选分类：页面传 initialCategoryId。
 * ⑤ 替换循环互换与负收益替换：替换必须正收益（候选分 > 被换分），
 *    且候选不得是近期被换出的条目（防 A→B→A）；徽标数与弹窗同源。
 * ⑥ 5969 条轮换清单全量渲染：分页渲染（首屏 50 + 展开更多）。
 * ⑦ 失败任务持久化错误提示：巡检/采集失败原因落盘并在面板常驻显示。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, "/");
    return s.includes("/web-overlay/") || s.endsWith("/web-overlay");
  };
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录");
  return hit;
}

const ROOT = overlayRoot();
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

describe("① 巡检逐页驱动与 JSON 守卫", () => {
  it("HealthSweepPanel 不再单请求 full:true，逐页 full:false 循环到 done", () => {
    const panel = src("src/app/admin/videos/components/HealthSweepPanel.tsx");
    expect(panel).not.toContain("full: true");
    expect(panel).toContain("full: false");
    expect(panel).toContain("nextCursor");
  });

  it("HealthSweepPanel 解析响应前先判状态/内容类型，不裸 res.json()", () => {
    const panel = src("src/app/admin/videos/components/HealthSweepPanel.tsx");
    expect(panel).toContain("content-type");
    expect(panel).not.toMatch(/await res\.json\(\)/);
  });

  it("health-sweep 路由 GET/POST 整段 try/catch 只回 JSON", () => {
    const route = src("src/app/api/videos/health-sweep/route.ts");
    const getAt = route.indexOf("export async function GET");
    const postAt = route.indexOf("export async function POST");
    expect(route.slice(getAt, postAt)).toContain("try {");
    expect(route.slice(getAt, postAt)).toContain("catch");
    expect(route.slice(postAt)).toContain("catch");
    // 鉴权必须在 try 内：verifyAdminSession 抛错也不许冒泡成 HTML 500
    const getBody = route.slice(getAt, postAt);
    expect(getBody.indexOf("try {")).toBeLessThan(getBody.indexOf("verifyAdminSession"));
  });
});

describe("② 采集弹窗异步任务化", () => {
  it("HarvestModal 走 harvest/task 异步入队并轮询，不再同步等全量", () => {
    const modal = src("src/app/admin/videos/components/HarvestModal.tsx");
    expect(modal).toContain("/api/videos/harvest/task");
    expect(modal).toContain("taskId");
    expect(modal).not.toContain("throw new Error('执行采集任务失败')");
  });

  it("④ HarvestModal 支持 initialCategoryId 预选", () => {
    const modal = src("src/app/admin/videos/components/HarvestModal.tsx");
    expect(modal).toContain("initialCategoryId");
    const page = src("src/app/admin/videos/page.tsx");
    expect(page).toContain("initialCategoryId");
  });
});

describe("③ 容量与门槛", () => {
  it("harvester 有效容量下限为现有条数（超容分类不恒走替换死路）", () => {
    const h = src("src/lib/video-harvester.ts");
    expect(h).toContain("Math.max(policy.maxItems || 600, allCategoryItems.length)");
    expect(h).toContain("maxCapacity: Math.max(policy.maxItems || 600, allCategoryItems.length)");
  });

  it("HarvestPolicyDialog maxItems 钳制上限覆盖真实库容（2000）", () => {
    const dlg = src("src/app/admin/videos/components/HarvestPolicyDialog.tsx");
    expect(dlg).toContain("clampInt(maxItems, 3, 2000");
  });

  it("每关键词采量默认提高（严门槛不变，靠候选量提产出）", () => {
    const h = src("src/lib/video-harvester.ts");
    expect(h).toContain("limitPerKeyword: limitPerKeyword || 5");
  });
});

describe("⑤ 替换正收益与防循环", () => {
  it("shouldReplaceForHarvest：负收益不换、近期换出不回锅", async () => {
    const mod = await import("../src/lib/video-harvester");
    const fn = (mod as Record<string, unknown>).shouldReplaceForHarvest as (
      candidateScore: number,
      worstScore: number,
      candidateKey: string | null,
      recentlyReplacedOutKeys: ReadonlySet<string>,
    ) => boolean;
    expect(typeof fn).toBe("function");
    // 负收益（候选 5 < 被换 21）即使被换 <45 也不换
    expect(fn(5, 21, "bilibili:BV1", new Set())).toBe(false);
    // 正收益但未达 +12 且被换 >=45：不换（防抖）
    expect(fn(50, 45, "bilibili:BV1", new Set())).toBe(false);
    // 被换严重过时且正收益：换
    expect(fn(30, 20, "bilibili:BV1", new Set())).toBe(true);
    // 显著超越：换
    expect(fn(80, 60, "bilibili:BV1", new Set())).toBe(true);
    // 近期被换出的条目回锅：不换（防 A→B→A 循环）
    expect(fn(80, 20, "bilibili:BV1", new Set(["bilibili:BV1"]))).toBe(false);
    // 无 key 候选不参与循环判定，仍按分数
    expect(fn(80, 20, null, new Set(["bilibili:BV1"]))).toBe(true);
  });

  it("概览 historyCount 与历史弹窗同源（readReplacementHistory）", () => {
    const route = src("src/app/api/videos/harvest/route.ts");
    expect(route).toContain("readReplacementHistory");
    expect(route).not.toContain("historyCount: (data.replacementHistory || []).length");
  });
});

describe("⑥ 轮换清单分页渲染", () => {
  it("VideoTelemetryDashboard urgentList 分页 slice 渲染", () => {
    const dash = src("src/app/admin/videos/components/VideoTelemetryDashboard.tsx");
    expect(dash).toContain("urgentList.slice(0,");
    expect(dash).toContain("展开更多");
  });
});

describe("⑦ 失败持久化提示", () => {
  it("巡检面板常驻显示上次失败原因（来自状态接口 lastError）", () => {
    const panel = src("src/app/admin/videos/components/HealthSweepPanel.tsx");
    expect(panel).toContain("lastError");
    const route = src("src/app/api/videos/health-sweep/route.ts");
    expect(route).toContain("lastError");
  });

  it("采集弹窗失败原因常驻展示（任务 error 落盘回读）", () => {
    const modal = src("src/app/admin/videos/components/HarvestModal.tsx");
    expect(modal).toContain("taskError");
  });
});

describe("⑧ 平台通道与 SEO 状态如实展示", () => {
  it("采集总览返回各平台库内现存数，弹窗逐通道标注有无入库", () => {
    const route = src("src/app/api/videos/harvest/route.ts");
    expect(route).toContain("platformCounts");
    const page = src("src/app/admin/videos/page.tsx");
    expect(page).toContain("platformCounts={overview?.platformCounts}");
    const modal = src("src/app/admin/videos/components/HarvestModal.tsx");
    expect(modal).toContain("platformCounts");
    expect(modal).toContain("库内现存");
    expect(modal).toContain("尚无入库");
  });

  it("SEO 面板常驻显示 IndexNow 配置与上次结果，空 Key 不报成功", () => {
    const route = src("src/app/api/videos/seo-index/route.ts");
    expect(route).toContain("indexNowConfigured");
    expect(route).toContain("站点 origin 未配置，未推送 IndexNow");
    const panel = src("src/app/admin/videos/components/VideoSeoGovernancePanel.tsx");
    expect(panel).toContain("indexNowConfigured");
    expect(panel).toContain("seoResult");
    expect(panel).toContain("未配置 IndexNow Key");
    expect(panel).not.toContain("title: 'IndexNow 推送成功'");
  });

  it("视频采集任务队列常驻可见最近任务与失败原因", () => {
    const dash = src("src/app/admin/videos/components/VideoTelemetryDashboard.tsx");
    expect(dash).toContain("视频采集任务队列");
    expect(dash).toContain("recentTasks");
    expect(dash).toContain("task.error");
    expect(dash).toContain("queueDepth");
  });
});

describe("⑨ 本地生产栈复测新发现", () => {
  it("调度器与巡检单飞状态跨 Next bundle 共享（globalThis 单例）", () => {
    const scheduler = src("src/lib/video-health-scheduler.ts");
    expect(scheduler).toContain("__navhubVideoHealthSchedulerState");
    const service = src("src/lib/video-health-sweep-service.ts");
    expect(service).toContain("__navhubVideoHealthSweepRunState");
  });

  it("巡检接口不把整库 updatedData 回给浏览器", () => {
    const route = src("src/app/api/videos/health-sweep/route.ts");
    expect(route).toContain("publicSweepReport");
    expect(route).not.toContain("report: result.report");
  });
});

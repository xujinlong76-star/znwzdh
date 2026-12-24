import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  IMPORT_HEALTH_BUCKET_META,
  healthDotClass,
  healthPillClass,
  healthVisualTone,
  importHealthBucket,
  isBotBlockStatus,
  isFailingHealthState,
  showHealthBadgeOnCard,
  siteHealthBadge,
  siteHealthState,
} from "../src/lib/site-health";

/**
 * 站点巡检徽标守卫（2026-10-22）。
 *
 * 真实缺陷：health 对象只要存在就渲染「SLA 正常 / 响应缓慢」，但库里
 * 86% 的站点从未巡检（lastCheckedAt 为空），会被误标成「响应缓慢」；
 * 「SLA」是内部术语，对访客没有意义。
 *
 * 口径：只有完成过巡检才展示；文案只陈述可验证事实（HTTP 状态码 /
 * 「近期不可达」），不臆测原因。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
// fixture 口径变更（线248 提交2，非放宽）：存量 CHECKED=1792581464978 用例固定
// 系统时刻为巡检后 1 分钟（fresh），保原分级/配色断言；stale 行为见 site-health-state。
beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(1792581464978 + 60_000); });
afterAll(() => { vi.useRealTimers(); });

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

describe("站点巡检徽标", () => {
  it("没有 health 或从未巡检时不渲染", () => {
    expect(siteHealthBadge(null)).toBeNull();
    expect(siteHealthBadge(undefined)).toBeNull();
    expect(siteHealthBadge({ ok: true, httpStatus: null, latencyMs: null, lastCheckedAt: null })).toBeNull();
  });

  it("巡检成功显示「可访问」，并保留延迟", () => {
    expect(
      siteHealthBadge({ ok: true, httpStatus: 200, latencyMs: 87, lastCheckedAt: 1792581464978 }),
    ).toEqual({ tone: "ok", label: "可访问", latencyMs: 87 });
  });

  it("巡检失败按分级写种类词（03 §3.2）：单次 5xx 是疑似服务端错误，无状态码只说检测异常", () => {
    expect(
      siteHealthBadge({ ok: false, httpStatus: 503, latencyMs: null, lastCheckedAt: 1792581464978 }),
    ).toEqual({ tone: "warn", label: "服务端错误 (503)", latencyMs: null });
    expect(
      siteHealthBadge({ ok: false, httpStatus: null, latencyMs: 10004, lastCheckedAt: 1792581464978 }),
    ).toEqual({ tone: "warn", label: "近期检测异常", latencyMs: 10004 });
  });

  it("详情页与速览弹窗共用该口径（03 §3.1：直接调 siteHealthState），不再出现 SLA 文案", () => {
    for (const rel of [
      "src/components/site-detail-view.tsx",
      "src/components/site-peek-dialog.tsx",
    ]) {
      const src = overlayFile(rel);
      expect(src).toContain("siteHealthState(");
      expect(src).not.toContain("SLA 正常");
      expect(src).not.toContain("SLA:");
    }
  });

  it("401/403/429 是「拒绝自动访问」而不是下线：详情页要解释，别只甩状态码", () => {
    // 15 个 broken 站点全部是 401/403 反爬（ChatGPT / npm / Stack Overflow…）
    expect(isBotBlockStatus(401)).toBe(true);
    expect(isBotBlockStatus(403)).toBe(true);
    expect(isBotBlockStatus(429)).toBe(true);
    expect(isBotBlockStatus(500)).toBe(false);
    expect(isBotBlockStatus(404)).toBe(false);
    expect(isBotBlockStatus(null)).toBe(false);
    expect(isBotBlockStatus(undefined)).toBe(false);

    const src = overlayFile("src/components/site-detail-view.tsx");
    expect(src).toContain("isBotBlockStatus(site.health?.httpStatus)");
    expect(src).toContain("不代表站点无法打开");
  });
});

describe("徽标配色 Token 化（2026-11-25 UI 评审 P1-4）", () => {
  const CHECKED = 1792581464978;
  const fast = siteHealthState({ ok: true, httpStatus: 200, latencyMs: 87, lastCheckedAt: CHECKED }, CHECKED + 60_000);
  const slow = siteHealthState({ ok: true, httpStatus: 200, latencyMs: 7035, lastCheckedAt: CHECKED }, CHECKED + 60_000);
  const warn = siteHealthState({ ok: false, httpStatus: null, latencyMs: null, lastCheckedAt: CHECKED });
  const dead = siteHealthState({
    ok: false,
    httpStatus: 404,
    latencyMs: null,
    lastCheckedAt: CHECKED,
    consecutiveFailures: 2,
  });

  it("点色三档全走 Token：快站绿、慢站琥珀、失效红；慢站不亮绿灯", () => {
    expect(healthVisualTone(fast)).toBe("ok");
    expect(healthDotClass(fast)).toBe("bg-success");
    expect(healthVisualTone(slow)).toBe("warn");
    expect(healthDotClass(slow)).toBe("bg-pinned");
    expect(healthDotClass(warn)).toBe("bg-pinned");
    expect(healthVisualTone(dead)).toBe("error");
    expect(healthDotClass(dead)).toBe("bg-destructive");
    // 慢站转琥珀警示档，但语义 tone 保持 ok（慢 ≠ 失效）
    expect(slow?.tone).toBe("ok");
    expect(isFailingHealthState(slow)).toBe(false);
  });

  it("胶囊文字档走 Token，不再出现 raw palette 类", () => {
    expect(healthPillClass(fast)).toContain("text-success-foreground");
    expect(healthPillClass(slow)).toContain("text-pinned-foreground");
    expect(healthPillClass(dead)).toContain("text-destructive-text");
    // 危险文字配方钉死 text-destructive-text + bg-destructive/15（/10 对比度不足，见 a11y-token-contrast）
    expect(healthPillClass(dead)).toContain("bg-destructive/15");
    for (const s of [fast, slow, warn, dead]) {
      expect(healthPillClass(s)).not.toMatch(/emerald|amber|rose-/);
      expect(healthDotClass(s)).not.toMatch(/emerald|amber|rose-/);
    }
  });

  it("三处徽章渲染点共用 healthDotClass：不再有 raw 点色、无条件脉动与内联延迟", () => {
    for (const rel of [
      "src/components/navigation-card.tsx",
      "src/components/site-detail-view.tsx",
      "src/components/site-peek-dialog.tsx",
    ]) {
      const src = overlayFile(rel);
      expect(src).toContain("healthDotClass(");
      // 旧点色三连（raw palette + 静态数据脉动）必须清零
      expect(src).not.toContain("bg-emerald-500 animate-pulse");
      // 延迟数字不进徽标正文（完整事实留在 title）
      expect(src).not.toMatch(/latencyMs\}ms/);
    }
  });
});

describe("导入体检分档（2026-11-30 commit 2：死链/疑似/慢/反爬/未检）", () => {
  const CHECKED = 1792581464978;

  it("死链 / 反爬 / 疑似按 state 直分，不重判状态码", () => {
    expect(importHealthBucket({ state: "dead", latencyMs: null, checkedAt: CHECKED })).toBe("dead");
    expect(importHealthBucket({ state: "suspect-bot", latencyMs: null, checkedAt: CHECKED })).toBe("bot");
    for (const state of [
      "suspect-parked",
      "suspect-soft404",
      "suspect-thin",
      "suspect-not-found",
      "suspect-server-error",
      "anomaly",
    ] as const) {
      expect(importHealthBucket({ state, latencyMs: null, checkedAt: CHECKED }), state).toBe("suspect");
    }
  });

  it("慢只是展示档：可访问 + 延迟 >3000ms 才算慢，state 仍是可访问", () => {
    expect(importHealthBucket({ state: "accessible", latencyMs: 87, checkedAt: CHECKED })).toBe("ok");
    expect(importHealthBucket({ state: "accessible", latencyMs: 3000, checkedAt: CHECKED })).toBe("ok");
    expect(importHealthBucket({ state: "accessible", latencyMs: 3001, checkedAt: CHECKED })).toBe("slow");
    expect(importHealthBucket({ state: "accessible", latencyMs: 7035, checkedAt: CHECKED })).toBe("slow");
    // 慢站不进「只看失效」：分档与过滤口径一致（慢 ≠ 死，不继承主卡片误报）
    expect(isFailingHealthState(siteHealthState({ ok: true, httpStatus: 200, latencyMs: 7035, lastCheckedAt: CHECKED }))).toBe(false);
  });

  it("没跑过巡检一律未检：state 缺失、checkedAt 为空、state 本身就是 unchecked", () => {
    expect(importHealthBucket(null)).toBe("unchecked");
    expect(importHealthBucket(undefined)).toBe("unchecked");
    expect(importHealthBucket({ state: "unchecked", latencyMs: null, checkedAt: null })).toBe("unchecked");
    // 有 state 但没 checkedAt 也算没跑过（不许凭空认领一次巡检）
    expect(importHealthBucket({ state: "dead", latencyMs: null, checkedAt: null })).toBe("unchecked");
  });

  it("分档文案六档齐全，死链档走危险 Token（bg-destructive/15）", () => {
    expect(Object.keys(IMPORT_HEALTH_BUCKET_META).sort()).toEqual(
      ["bot", "dead", "ok", "slow", "suspect", "unchecked"],
    );
    expect(IMPORT_HEALTH_BUCKET_META.dead.label).toBe("死链");
    expect(IMPORT_HEALTH_BUCKET_META.suspect.label).toBe("疑似");
    expect(IMPORT_HEALTH_BUCKET_META.slow.label).toBe("慢");
    expect(IMPORT_HEALTH_BUCKET_META.bot.label).toBe("反爬");
    expect(IMPORT_HEALTH_BUCKET_META.unchecked.label).toBe("未检");
    expect(IMPORT_HEALTH_BUCKET_META.ok.label).toBe("可访问");
    expect(IMPORT_HEALTH_BUCKET_META.dead.className).toContain("bg-destructive/15");
    expect(IMPORT_HEALTH_BUCKET_META.dead.className).toContain("text-destructive-text");
  });
});

describe("主卡片徽标收敛（2026-11-30 P1 数据卫生）", () => {
  const CHECKED = 1792581464978;
  const stateOf = (health: Parameters<typeof siteHealthState>[0]) => siteHealthState(health);

  it("探针侧慢标签不上主卡片：Next.js 1303ms / Claude 3512ms 这类站主卡片无徽标", () => {
    // 实测根因：探针位于受限网络，前端分类 130/160 个已巡检站被标慢（81%），
    // 单点延迟不是站点对用户慢的证据；慢标签只进详情页/速览弹窗。
    const nextjs = stateOf({ ok: true, httpStatus: 200, latencyMs: 1303, lastCheckedAt: CHECKED });
    expect(nextjs?.label).toBe("响应较慢");
    expect(showHealthBadgeOnCard(nextjs)).toBe(false);
    const claude = stateOf({ ok: true, httpStatus: 200, latencyMs: 3512, lastCheckedAt: CHECKED });
    expect(claude?.label).toBe("响应缓慢");
    expect(showHealthBadgeOnCard(claude)).toBe(false);
    // 边界：恰 1000ms 不算慢（>1000 才分档），仍展示「可访问」
    const edge = stateOf({ ok: true, httpStatus: 200, latencyMs: 1000, lastCheckedAt: CHECKED });
    expect(edge?.label).toBe("可访问");
    expect(showHealthBadgeOnCard(edge)).toBe(true);
    // 1001ms 即慢，收敛
    expect(showHealthBadgeOnCard(stateOf({ ok: true, httpStatus: 200, latencyMs: 1001, lastCheckedAt: CHECKED }))).toBe(false);
  });

  it("探针本身失败不上主卡片：ChatGPT/SolidJS 10s 超时被标「近期检测异常」，主卡片无徽标", () => {
    const chatgpt = stateOf({ ok: false, httpStatus: null, latencyMs: 10016, lastCheckedAt: CHECKED });
    expect(chatgpt?.label).toBe("近期检测异常");
    expect(showHealthBadgeOnCard(chatgpt)).toBe(false);
    const solidjs = stateOf({ ok: false, httpStatus: null, latencyMs: 10441, lastCheckedAt: CHECKED });
    expect(showHealthBadgeOnCard(solidjs)).toBe(false);
  });

  it("硬事实档与快速可访问仍上主卡片：已失效、疑似反爬、疑似停放/软 404/内容过薄、可访问", () => {
    const fast = stateOf({ ok: true, httpStatus: 200, latencyMs: 87, lastCheckedAt: CHECKED });
    expect(fast?.label).toBe("可访问");
    expect(showHealthBadgeOnCard(fast)).toBe(true);
    const dead = stateOf({ ok: false, httpStatus: 404, latencyMs: null, lastCheckedAt: CHECKED, consecutiveFailures: 2 });
    expect(showHealthBadgeOnCard(dead)).toBe(true);
    const bot = stateOf({ ok: false, httpStatus: 403, latencyMs: null, lastCheckedAt: CHECKED });
    expect(bot?.state).toBe("suspect-bot");
    expect(showHealthBadgeOnCard(bot)).toBe(true);
    const parked = stateOf({ ok: true, httpStatus: 200, latencyMs: null, lastCheckedAt: CHECKED, auditStatus: "SUSPICIOUS_PARKED", auditConfidence: 0.95 });
    expect(showHealthBadgeOnCard(parked)).toBe(true);
    const soft404 = stateOf({ ok: true, httpStatus: 200, latencyMs: null, lastCheckedAt: CHECKED, auditStatus: "SOFT_404", auditConfidence: 0.95 });
    expect(showHealthBadgeOnCard(soft404)).toBe(true);
    expect(showHealthBadgeOnCard(null)).toBe(false);
    expect(showHealthBadgeOnCard(undefined)).toBe(false);
  });

  it("收敛只影响主卡片：详情页与速览弹窗仍直接调 siteHealthState，不走本函数", () => {
    for (const rel of [
      "src/components/site-detail-view.tsx",
      "src/components/site-peek-dialog.tsx",
    ]) {
      const src = overlayFile(rel);
      expect(src).toContain("siteHealthState(");
      expect(src).not.toContain("showHealthBadgeOnCard");
    }
    // 主卡片 4 处渲染点全部经本函数收敛
    const card = overlayFile("src/components/navigation-card.tsx");
    expect(card).toContain("showHealthBadgeOnCard");
    const uses = card.match(/showHealthBadgeOnCard\(healthState\)/g) ?? [];
    expect(uses.length).toBe(4);
  });
});

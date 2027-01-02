import { afterAll, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import {
  ALL_SITES_ACCESSIBLE_EMPTY_TEXT,
  FailingOnlyToggle,
  NavigationCard,
} from "../src/components/navigation-card";
import { TooltipProvider } from "../src/components/ui/tooltip";
import type { NavigationSubItem } from "../src/types/navigation";

/**
 * 卡片健康徽标渲染测试（03 §9 验收第 5 条）。
 *
 * 渲染层走 renderToString（不跑 effect、不走真实网络，见 drama-rankings-section.test.ts
 * 同款体例）：卡片级 Hook 用 vi.mock 注入固定值，只钉徽标本身——
 * 有 health 画徽标、无 health 不占位、title 含状态码与巡检日期、零新增网络请求。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

function stripComments(source: string): string {
  let out = "";
  let i = 0;
  let st = "code";
  while (i < source.length) {
    const c = source[i];
    const n = source[i + 1];
    if (st === "code") {
      if (c === "/" && n === "*") { out += "  "; i += 2; st = "block"; continue; }
      if (c === "/" && n === "/") { out += "  "; i += 2; st = "line"; continue; }
      if (c === "'" || c === '"' || c === "`") { out += c; i++; st = c; continue; }
      if (c === "\\") { out += c + (n ?? ""); i += 2; continue; }
      out += c; i++; continue;
    }
    if (st === "line") { if (c === "\n") { out += "\n"; st = "code"; } else out += " "; i++; continue; }
    if (st === "block") { if (c === "*" && n === "/") { out += "  "; i += 2; st = "code"; continue; } out += c === "\n" ? "\n" : " "; i++; continue; }
    out += c;
    if (c === "\\") { out += n ?? ""; i += 2; continue; }
    if (c === st) st = "code";
    i++;
  }
  return out;
}

vi.mock("@/components/ui/use-toast", () => ({
  useToast: () => ({ toast: () => {} }),
  toast: () => {},
}));

vi.mock("@/lib/modular/feature-mask-store", () => {
  const effectiveCardElements = {
    showDescription: true,
    showTags: true,
    showPinnedBadge: true,
    showQuickLookBadge: false,
    // L3 目录新增 showHealth 后卡片按此开关门控健康徽标；桩须与生产默认一致（开）
    showHealth: true,
  };
  return {
    useFeatureMask: () => ({
      effectiveCardElements,
      isFeatureHidden: () => false,
      removeFeature: () => {},
    }),
    useCardFeatureMask: () => ({ effectiveCardElements, tooltipsHidden: false }),
  };
});

vi.mock("@/components/diy/diy-drag-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/diy/diy-drag-context")>()),
  useDiyDragHandleRef: () => null,
  useDiyDragActive: () => false,
  useIsDiyMergeTarget: () => false,
}));

vi.mock("@/lib/user-preferences", () => ({
  useExternalLinkTarget: (fallback: "_blank" | "_self" = "_blank") => fallback,
}));

vi.mock("@/components/favorite-button", () => ({
  FavoriteButton: () => null,
}));

afterAll(() => {
  vi.resetModules();
});

const CHECKED = Date.UTC(2026, 10, 19, 8, 0, 0);

/**
 * 测试用 health：NavigationSubItem['health'] 声明里还没有 audit 字段
 * （audit 字段透传是 W1 的 data-loader/types 项），运行时对象可多带
 * 它们，siteHealthState() 按 SiteHealthInput 读；这里只做类型层面的
 * 显式放宽，不改生产类型。
 */
type TestHealth = NonNullable<NavigationSubItem["health"]> & {
  auditStatus?: "HEALTHY" | "SUSPICIOUS_PARKED" | "SOFT_404" | "THIN_CONTENT";
  auditConfidence?: number;
  consecutiveFailures?: number;
};

function itemWithHealth(health?: TestHealth): NavigationSubItem {
  return {
    id: "nav-da02af4f6414",
    title: "示例站",
    href: "https://example.com/",
    description: "示例描述",
    enabled: true,
    ...(health ? { health: health as NavigationSubItem["health"] } : {}),
  };
}

function renderCard(
  item: NavigationSubItem,
  extraProps: { cardDisplayMode?: "compact" | "standard" | "rich"; showFailingOnly?: boolean } = {},
): string {
  // 卡片根节点就是 <Tooltip>：Radix 要求包在 TooltipProvider 里（生产由应用根节点提供）
  return renderToString(
    createElement(TooltipProvider, null, createElement(NavigationCard, { item, ...extraProps })),
  );
}

describe("卡片健康徽标渲染（§9 第 5 条）", () => {
  it("有巡检 health 的卡片画徽标：状态词 + Token 点色；延迟只进 title 不进正文", () => {
    const html = renderCard(
      itemWithHealth({ ok: true, httpStatus: 200, latencyMs: 123, lastCheckedAt: CHECKED }),
    );
    expect(html).toContain("可访问");
    // 2026-11-25 P1-4：延迟数字不再进徽标正文（React SSR 会插 <!-- -->，同样先去掉再断言）
    expect(html.replace(/<!-- -->/g, "")).not.toContain("(123ms)");
    // 点色断言钉 span 本身（操作栏另有 hover:bg-success/10 之类的交互类，不能整串断言）
    expect(html).toContain("rounded-full bg-success");
    expect(html).toContain('title="HTTP 200 · 123ms · 巡检于 2026-11-19"');
    expect(html).not.toContain("看存档");
  });

  it("主卡片不贴慢标签：>3s 慢站主卡片无「响应缓慢」徽标（2026-11-30 P1 数据卫生：探针侧延迟是误报，慢标签只进详情页/速览弹窗；旧断言按新行为改写）", () => {
    const sluggish = itemWithHealth({ ok: true, httpStatus: 200, latencyMs: 7035, lastCheckedAt: CHECKED });
    const html = renderCard(sluggish);
    // 慢标签收进详情页/速览弹窗，主卡片不外显（Next.js 1303ms、Claude 3512ms 等站曾因此被误伤）
    expect(html).not.toContain("响应缓慢");
    expect(html).not.toContain("响应较慢");
    // 徽标整体不渲染：连带无健康 title（完整事实只在详情页）
    expect(html).not.toContain('title="HTTP 200 · 7035ms · 巡检于 2026-11-19"');
    expect(html).toContain("示例站");
    // 慢 ≠ 失效：开关打开时慢站整卡不渲染（与可访问同口径，不变）
    expect(renderCard(sluggish, { showFailingOnly: true })).toBe("");
  });

  it("主卡片不贴慢标签：1–3s 慢站主卡片无「响应较慢」徽标（旧断言按新行为改写，原因同上）", () => {
    const html = renderCard(
      itemWithHealth({ ok: true, httpStatus: 200, latencyMs: 1500, lastCheckedAt: CHECKED }),
    );
    expect(html).not.toContain("响应较慢");
    expect(html).not.toContain("响应缓慢");
    expect(html).not.toContain('title="HTTP 200 · 1500ms · 巡检于 2026-11-19"');
    expect(html).toContain("示例站");
  });

  it("主卡片不贴检测异常：探针超时站主卡片无「近期检测异常」徽标（ChatGPT/SolidJS 10s 超时是探针侧失败，不等于站点不可达）", () => {
    const html = renderCard(
      itemWithHealth({ ok: false, httpStatus: null, latencyMs: 10016, lastCheckedAt: CHECKED }),
    );
    expect(html).not.toContain("近期检测异常");
    expect(html).toContain("示例站");
  });

  it("已失效卡片画「已失效 · 看存档」+ 看存档链接（* 回落最新快照）", () => {
    const html = renderCard(
      itemWithHealth({ ok: false, httpStatus: 404, lastCheckedAt: CHECKED, consecutiveFailures: 2 }),
    );
    expect(html).toContain("已失效 · 看存档");
    expect(html).toContain("看存档");
    expect(html).toContain("https://web.archive.org/web/*/https://example.com/");
    expect(html).toContain('title="查看最近存档快照"');
    expect(html).toContain('title="HTTP 404 · 巡检于 2026-11-19"');
  });

  it("疑似失效卡片画「疑似失效 · 看存档」+ 看存档链接", () => {
    const html = renderCard(
      itemWithHealth({
        ok: true,
        httpStatus: 200,
        lastCheckedAt: CHECKED,
        auditStatus: "SOFT_404",
        auditConfidence: 0.95,
      }),
    );
    expect(html).toContain("疑似失效 · 看存档");
    expect(html).toContain("看存档");
  });

  it("无 health 的卡片不占位：无徽标文案、无占位文案", () => {
    const html = renderCard(itemWithHealth());
    expect(html).not.toContain("可访问");
    expect(html).not.toContain("疑似");
    expect(html).not.toContain("已失效");
    expect(html).not.toContain("近期检测异常");
    expect(html).not.toContain("看存档");
    expect(html).not.toContain("检测中");
    expect(html).not.toContain("巡检于");
    expect(html).toContain("示例站");
  });

  it("紧凑与丰富形态同样画徽标", () => {
    const healthy = itemWithHealth({ ok: true, httpStatus: 200, latencyMs: 87, lastCheckedAt: CHECKED });
    expect(renderCard(healthy, { cardDisplayMode: "compact" })).toContain("可访问");
    expect(renderCard(healthy, { cardDisplayMode: "rich" })).toContain("可访问");
  });

  it("徽标零新增网络请求：渲染过程不调用 fetch", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      renderCard(itemWithHealth({ ok: true, httpStatus: 200, latencyMs: 123, lastCheckedAt: CHECKED }));
      renderCard(itemWithHealth());
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
    // 源码级守卫：卡片文件里没有任何 fetch 调用
    expect(overlayFile("src/components/navigation-card.tsx")).not.toMatch(/\bfetch\s*\(/);
  });
});

describe("「只看失效」开关（§7）", () => {
  it("开关打开时只留失效侧卡片：可访问与未巡检整卡不渲染", () => {
    expect(
      renderCard(itemWithHealth({ ok: true, httpStatus: 200, lastCheckedAt: CHECKED }), {
        showFailingOnly: true,
      }),
    ).toBe("");
    expect(renderCard(itemWithHealth(), { showFailingOnly: true })).toBe("");
    expect(
      renderCard(
        itemWithHealth({ ok: false, httpStatus: 404, lastCheckedAt: CHECKED, consecutiveFailures: 2 }),
        { showFailingOnly: true },
      ),
    ).toContain("已失效 · 看存档");
  });

  it("开关默认关闭：不传 showFailingOnly 时全站卡片都渲染", () => {
    expect(renderCard(itemWithHealth())).toContain("示例站");
  });

  it("开关组件渲染「只看失效」+ role=switch；空态文案为“全部站点均可访问”", () => {
    expect(ALL_SITES_ACCESSIBLE_EMPTY_TEXT).toBe("全部站点均可访问");
    const html = renderToString(
      createElement(FailingOnlyToggle, { checked: false, onChange: () => {} }),
    );
    expect(html).toContain("只看失效");
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    const onHtml = renderToString(
      createElement(FailingOnlyToggle, { checked: true, onChange: () => {} }),
    );
    expect(onHtml).toContain('aria-checked="true"');
  });

  it("源码守卫：开关状态纯受控，不进 URL、不持久化", () => {
    const code = stripComments(overlayFile("src/components/navigation-card.tsx"));
    expect(code).toContain("showFailingOnly = false");
    expect(code).toContain("if (showFailingOnly && !isFailingHealthState(healthState)) return null");
    // FailingOnlyToggle 是纯受控开关：点击只调 onChange(!checked)，不读写存储或地址栏
    const toggleAt = code.indexOf("export function FailingOnlyToggle");
    expect(toggleAt).toBeGreaterThan(-1);
    const toggleEnd = code.indexOf("export const ALL_SITES_ACCESSIBLE_EMPTY_TEXT", toggleAt);
    expect(toggleEnd).toBeGreaterThan(toggleAt);
    const toggleBody = code.slice(toggleAt, toggleEnd);
    expect(toggleBody).toContain("onClick={() => onChange(!checked)}");
    expect(toggleBody).not.toMatch(/useState|useEffect|readRaw|writeRaw/);
    // 卡片文件里开关不读写 URL 参数与本地存储
    expect(code).not.toContain("useSearchParams");
    expect(code).not.toContain("history.replaceState");
    expect(code).not.toContain("history.pushState");
    expect(code).not.toContain("localStorage");
    expect(code).not.toContain("sessionStorage");
  });
});

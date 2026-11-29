/**
 * 首页常驻价值主张副文案（2026-11-29 16:22 进化轮）。
 *
 * 背景：首屏瘦身后副标题只在首访出现 6 秒即收起，回访用户首屏没有任何价值
 * 主张文案；且 tagline 回退链可能吐出过时的上游描述句（设计书签站口径）。
 * 本轮改动：HomeSubtitleHint 改为常驻单行（未聚焦显示 tagline，聚焦搜索
 * 切操作提示，X 永久关闭）；内容源 basic.tagline 写成与 meta 一致的句子。
 *
 * 仓库 vitest 是 node 环境、无 jsdom：组件挂载行为（mounted / localStorage /
 * focusin）无法在此断言，按惯例分三层验证——内容源断言、normalizeSettings
 * 纯函数断言、源码结构守卫；另加 renderToString 断言 SSR 输出为空（mounted
 * 前不渲染，无水合差）。浏览器实测（双视口常驻行 + 390px 不溢出）走 E2E。
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

import { HOME_VALUE_PROP, HomeSubtitleHint } from "../src/components/home-subtitle-hint";
import { normalizeSettings } from "../src/lib/site-settings";

/**
 * 定位 overlay 里的源码文件。测试文件有两份（overlay 源 + apps/web 里的镜像），
 * 相对路径不同，因此按「路径里必须含 web-overlay」消歧——镜像副本若误指向
 * apps/web/src，就会去校验上游底座那份文件，断言失去意义。
 */
function overlaySource(rel: string): string {
  const candidates = [`../${rel}`, `../../web-overlay/${rel}`].map(
    (p) => fileURLToPath(new URL(p, import.meta.url)),
  );
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 的 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

function overlayJson(rel: string): Record<string, any> {
  return JSON.parse(overlaySource(rel)) as Record<string, any>;
}

/**
 * 构建期基线：site.json basic.tagline。
 *
 * 注意口径（2026-11-29 16:22 轮浏览器实测钉死）：运行时 siteData 不是读这个
 * 文件——`getFileContent` 经 STORAGE_ADAPTER=http 读中枢，中枢值优先；本文件
 * 只是中枢不可达/返回空时的构建期基线（见 github.ts baselineSite）。中枢
 * basic 当前没有 tagline 字段，所以线上实际渲染的是中枢 description
 * （「AI 原生的网址导航 —— 支持中文语义检索、拼音与关键词混合召回」）。
 * 想让新句真正上首屏，须由用户在管理后台「站点设置」里把中枢 tagline
 * 改成同一句（或调 POST /api/site），不能只改本文件。以下断言只守基线：
 * 基线 tagline 必须是新句，且 SEO 描述仍走合成（description <60 字）。
 */
describe("构建期基线：site.json basic.tagline", () => {
  it("tagline 就是常驻价值主张句，且在 schema 上限（120 字）内", () => {
    const site = overlayJson("src/navsphere/content/site.json");
    expect(site.basic.tagline).toBe(HOME_VALUE_PROP);
    expect(site.basic.tagline).toBe("说一句话，AI 帮你找到对的网站");
    expect(site.basic.tagline.length).toBeLessThanOrEqual(120);
  });

  it("SEO 描述不动：description 仍是旧句（<60 字），getHomeSeo 继续走合成描述", () => {
    const site = overlayJson("src/navsphere/content/site.json");
    expect(typeof site.basic.description).toBe("string");
    expect(site.basic.description.length).toBeLessThan(60);
  });
});

describe("normalizeSettings：tagline 直通 homeControl.basic", () => {
  it("site.json 的 tagline 原样进入 homeControl.basic.tagline", () => {
    const site = overlayJson("src/navsphere/content/site.json");
    const settings = normalizeSettings(site);
    expect(settings.basic.tagline).toBe("说一句话，AI 帮你找到对的网站");
  });

  it("没配 tagline 时不凭空造一个（下游回退链自行兜底）", () => {
    const settings = normalizeSettings({ basic: { title: "x" } });
    expect(settings.basic.tagline).toBeUndefined();
  });

  it("超长 tagline 按 schema 上限截到 120 字", () => {
    const settings = normalizeSettings({ basic: { tagline: "啊".repeat(200) } });
    expect(settings.basic.tagline?.length).toBe(120);
  });
});

describe("HomeSubtitleHint：常驻行为源码守卫", () => {
  const src = overlaySource("src/components/home-subtitle-hint.tsx");

  it("不再有 6 秒自动收起与首访门：无定时器、无 visited 键、无 isFirstVisit", () => {
    expect(src).not.toContain("6000");
    expect(src).not.toContain("setTimeout");
    expect(src).not.toContain("autoHidden");
    expect(src).not.toContain("navhub:visited");
    expect(src).not.toContain("isFirstVisit");
  });

  it("唯一渲染门是 mounted + 未关闭：回访用户也看得到", () => {
    expect(src).toContain("if (!mounted || dismissed) return null");
    expect(src).not.toMatch(/if \(!isFirstVisit/);
  });

  it("缺省文案就是价值主张句，旧口径「研发效率中枢」已清掉", () => {
    expect(src).toContain("HOME_VALUE_PROP = '说一句话，AI 帮你找到对的网站'");
    expect(src).toContain("tagline || HOME_VALUE_PROP");
    expect(src).not.toContain("AI 原生智能网址导航与研发效率中枢");
  });

  it("搜索聚焦仍切操作提示，X 仍是永久关闭", () => {
    expect(src).toContain("按 / 呼出超级搜索，按 Esc 收起。");
    expect(src).toContain("navhub:subtitle-hint-dismissed");
    expect(src).toContain('aria-label="关闭副标题提示"');
  });

  it("SSR 输出为空：mounted 前不渲染，无水合差", () => {
    expect(renderToString(createElement(HomeSubtitleHint, { tagline: "说一句话，AI 帮你找到对的网站" }))).toBe("");
    expect(renderToString(createElement(HomeSubtitleHint, {}))).toBe("");
  });
});

describe("navigation-content：tagline 回退链", () => {
  const src = overlaySource("src/components/navigation-content.tsx");

  it("HomeSubtitleHint 仍以 homeControl.basic.tagline 为第一来源，末级缺省是新句", () => {
    expect(src).toContain("homeControl.basic.tagline || siteData.basic.description || '说一句话，AI 帮你找到对的网站'");
  });

  it("旧口径缺省句已清掉", () => {
    expect(src).not.toContain("AI 原生智能网址导航与研发效率中枢");
  });
});

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeBrandName, sanitizeBrandText } from "../src/lib/brand";

/**
 * 首页标题旧品牌守卫（2026-12-23 实测）。
 *
 * 生产中枢 site.json 的 basic.title 仍是旧品牌完整标题
 * 「山羊胡导航 - AI工具与效率网址导航 | 平替选型与实战视频工作台」：
 * 首页 loadHomeSeo 判「完整标题」后原样透传，normalizeBrandName
 * 又只拦 NavSphere，旧品牌于是直达 <title>/og/JSON-LD。
 * 品牌词统一守卫只扫源码字面量，扫不到运行时配置值——本守卫
 * 钉住运行时收敛：配置里写什么旧品牌，渲染只出 58q8。
 */
const OLD = /山羊胡|shanyanghu/i;
const HERE = dirname(fileURLToPath(import.meta.url));

describe("首页标题品牌收敛", () => {
  it("旧品牌完整标题 sanitize 后保留 SEO 后缀、只换品牌", () => {
    const out = sanitizeBrandText(
      "山羊胡导航 - AI工具与效率网址导航 | 平替选型与实战视频工作台",
    );
    expect(out).toBe("58q8导航 - AI工具与效率网址导航 | 平替选型与实战视频工作台");
    expect(out).not.toMatch(OLD);
  });

  it("normalizeBrandName 收敛旧品牌裸名与英文旧名", () => {
    expect(normalizeBrandName("山羊胡导航")).toBe("58q8导航");
    expect(normalizeBrandName("山羊胡")).toBe("58q8");
    expect(normalizeBrandName("Shanyanghu导航")).toBe("58q8导航");
    expect(normalizeBrandName("NavSphere导航")).toBe("58q8");
    expect(normalizeBrandName("58q8导航")).toBe("58q8导航");
    expect(normalizeBrandName("")).toBe("58q8");
    expect(normalizeBrandName(null)).toBe("58q8");
  });

  it("描述/关键词里的旧品牌一并收敛", () => {
    expect(sanitizeBrandText("山羊胡导航,shanyanghu,网址大全")).toBe(
      "58q8导航,58q8,网址大全",
    );
  });

  it("首页完整标题路径必须过 sanitizeBrandText，不许 rawTitle 原样透传", () => {
    const page = readFileSync(resolve(HERE, "../src/app/page.tsx"), "utf8");
    expect(page).toContain("sanitizeBrandText");
    expect(page).not.toMatch(/titleLooksComplete\s*\?\s*rawTitle\s*:/);
  });
});

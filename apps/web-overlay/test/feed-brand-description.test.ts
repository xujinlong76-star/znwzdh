import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeBrandText } from "../src/lib/brand";

/**
 * feed 频道描述品牌收敛守卫（2026-12-27 fixall）。
 *
 * feed.xml/route.ts 的频道 title 已过 normalizeBrandName，但
 * basic.description 此前原样透传进 RSS 频道描述：它是运行时配置值，
 * 源码字面量守卫扫不到，生产配置一旦含旧品牌就会直达订阅者。
 * manifest.ts 的 description 早已套 sanitizeBrandText，feed 是漏网处。
 * 本守卫钉住接线：描述必须过 sanitizeBrandText，且保留 null 语义
 * （feed.ts 的「<title> 最新收录的站点」兜底不变）。
 */
const HERE = dirname(fileURLToPath(import.meta.url));

describe("feed 频道描述品牌收敛", () => {
  it("route.ts 描述必须过 sanitizeBrandText，不许原样透传", () => {
    const route = readFileSync(
      resolve(HERE, "../src/app/feed.xml/route.ts"),
      "utf8",
    );
    expect(route).toContain(
      "sanitizeBrandText(siteConfig.basic.description)",
    );
    expect(route).not.toMatch(
      /description:\s*siteConfig\?\.basic\?\.description\s*\?\?/,
    );
  });

  it("含旧品牌的描述收敛后只出 58q8、其余文案保留", () => {
    expect(sanitizeBrandText("山羊胡导航 - AI 工具与效率网址导航")).toBe(
      "58q8导航 - AI 工具与效率网址导航",
    );
    expect(sanitizeBrandText("shanyanghu 导航")).toBe("58q8 导航");
  });

  it("干净描述原样保留", () => {
    const clean = "AI 原生的网址导航 —— 支持中文语义检索";
    expect(sanitizeBrandText(clean)).toBe(clean);
  });
});

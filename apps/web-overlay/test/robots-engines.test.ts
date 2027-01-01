import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * robots 分引擎守卫（2026-12-24 SEO 审计 Medium#8：robots 无分引擎规则）。
 * 原则：分引擎只做显式声明与限速，绝不比 `*` 更严——搜索引擎与 AI 搜索
 * 爬虫的 Allow/Disallow 必须与 `*` 逐字一致（不误伤收录）；AI 训练爬虫
 * 是否整站禁抓是产品选择（待 William 定），本批只加 Crawl-delay 限速、
 * 不默默 Disallow: /。私密页继续走页面级 noindex、不进 Disallow。
 */
const src = readFileSync(
  join(process.cwd(), "apps/web-overlay/src/app/robots.ts"),
  "utf8",
);

const SEARCH_ENGINES = [
  "Googlebot",
  "Bingbot",
  "Baiduspider",
  "Sogou web spider",
  "360Spider",
];
const AI_SEARCH = ["OAI-SearchBot", "PerplexityBot", "Claude-SearchBot"];
const AI_TRAINING = ["GPTBot", "ClaudeBot", "CCBot", "Bytespider", "Google-Extended"];

describe("robots 分引擎：显式分组不误伤收录", () => {
  it("搜索引擎与 AI 搜索爬虫均有显式分组", () => {
    for (const ua of [...SEARCH_ENGINES, ...AI_SEARCH]) {
      expect(src, ua).toContain(`'${ua}'`);
    }
  });

  it("AI 训练爬虫显式分组且只限速不整站禁抓", () => {
    for (const ua of AI_TRAINING) {
      expect(src, ua).toContain(`'${ua}'`);
    }
    expect(src).toContain("crawlDelay");
    // 整站禁抓是产品选择，未定前不得出现 Disallow: /（allow '/' 不算）
    expect(src).not.toMatch(/disallow:\s*\[\s*'\/'\s*\]/);
    expect(src).not.toContain("disallow: '/'");
  });

  it("所有分组共用同一 DISALLOW 常量（与 * 逐字一致）", () => {
    expect(src).toMatch(/const DISALLOW = \[/);
    const uses = src.match(/disallow: DISALLOW/g) ?? [];
    // * + 搜索引擎 + AI 搜索 + AI 训练，共 3 处引用同一常量
    expect(uses.length).toBe(3);
    // 不得另写第二份 disallow 数组（防分引擎口径漂移）
    const arrays = src.match(/disallow:\s*\[/g) ?? [];
    expect(arrays.length).toBe(0);
  });

  it("私密页不进 Disallow（保 noindex 可读）", () => {
    for (const p of ["/me", "/favorites", "/signin", "/marketplace/mine"]) {
      expect(src).not.toContain(`'${p}'`);
    }
  });
});

describe("robots 静态文件禁入：防遮蔽 robots.ts 三组规则", () => {
  // 2026-12-28 全站审计 P1：宝塔站点根旧静态 robots.txt（单组、200B）
  // 遮蔽 Next robots.ts，分引擎 + AI 训练限速合并多日公网未生效。
  // 仓库侧防复发：任何 public/robots.txt 都会在部署后以静态文件形态
  // 抢占 /robots.txt（Next public 优先于 metadata 路由），故禁入仓；
  // 规则唯一事实源是 src/app/robots.ts。宝塔侧旧文件处置不在本守卫
  // 范围（服务器侧单独闭环），本守卫只保证仓库不再新增遮蔽源。
  it("overlay / web 镜像 / 仓库根均无 public/robots.txt", () => {
    for (const rel of [
      "apps/web-overlay/public/robots.txt",
      "apps/web/public/robots.txt",
      "public/robots.txt",
    ]) {
      expect(existsSync(join(process.cwd(), rel)), rel).toBe(false);
    }
  });
});

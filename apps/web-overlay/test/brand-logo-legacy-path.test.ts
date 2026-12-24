/**
 * 站点头部 Logo 加载失败修复守卫（58q8 巡检 ④）。
 *
 * 根因：上游默认品牌图 /assets/images/alogo.webp 与 favicon.webp 从未进
 * 过仓库（public/assets/ 目录不存在），Phase 2 批 E 已把**默认值**改指
 * /icons/icon-192.png；但已落库的旧站点配置里仍存着死路径，读侧归一化
 * 只验格式不验存活，死路径原样下发，侧栏 <Image> 又没有 onError 回退，
 * 头部 Logo 一直裂图。
 *
 * 修复口径（三层，任一层单独生效即可止血）：
 *   1. 读侧归一化（site-settings.normalizeSettings）与首页数据层
 *      （data-loader.processSiteData）把两个已知死路径映射到真实资产
 *      /icons/icon-192.png；管理员上传的 /api/site/asset/* 与外链不动；
 *   2. 侧栏 Logo <Image> 带 onError 回退到 /icons/icon-192.png，
 *      任何其它原因的加载失败都不再裂图；
 *   3. 回退资产本身必须真实存在于 public（本测试直读文件断言）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { processSiteData } from "@/lib/data-loader";
import { normalizeSettings } from "@/lib/site-settings";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");

describe("已知死路径映射到真实品牌资产", () => {
  it("normalizeSettings：旧 alogo/favicon 死路径 → /icons/icon-192.png", () => {
    const out = normalizeSettings({
      appearance: { logo: "/assets/images/alogo.webp", favicon: "/assets/images/favicon.webp" },
    });
    expect(out.appearance.logo).toBe("/icons/icon-192.png");
    expect(out.appearance.favicon).toBe("/icons/icon-192.png");
  });

  it("normalizeSettings：上传资产与外链原样保留", () => {
    const out = normalizeSettings({
      appearance: { logo: "/api/site/asset/logo-0123456789.png", favicon: "https://cdn.example.com/f.png" },
    });
    expect(out.appearance.logo).toBe("/api/site/asset/logo-0123456789.png");
    expect(out.appearance.favicon).toBe("https://cdn.example.com/f.png");
  });

  it("processSiteData：首页 siteData 同样映射（侧栏读的是这条链）", () => {
    const out = processSiteData({
      basic: { title: "测试站" },
      appearance: { logo: "/assets/images/alogo.webp", favicon: "/assets/images/favicon.webp", theme: "system" },
      navigation: { linkTarget: "_blank" },
    } as never);
    expect(out.appearance.logo).toBe("/icons/icon-192.png");
    expect(out.appearance.favicon).toBe("/icons/icon-192.png");
  });
});

describe("回退资产真实存在 + 侧栏加载失败回退", () => {
  it("public/icons/icon-192.png 与 public/logo.png 都是真实文件", () => {
    expect(existsSync(resolve(ROOT, "public/icons/icon-192.png"))).toBe(true);
    expect(existsSync(resolve(ROOT, "public/logo.png"))).toBe(true);
  });

  it("侧栏品牌 Logo 带 onError 回退，不再裸渲染配置值", () => {
    const sidebar = read("src/components/sidebar.tsx");
    expect(sidebar).toContain("onError");
    expect(sidebar).toContain("/icons/icon-192.png");
  });
});

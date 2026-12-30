/**
 * 首页 SSR 瘦身默认 + #880 缓存形态补齐（2026-12-23 线①）。
 * 真实旧错：生产 2 核/1.75G、nonce 档 connection() 使 HTML 壳每请求
 * 全量重渲染（814KB、TTFB 25-29s 降级样本）；SSR 旋钮默认 3 类/每组
 * 6 卡，ci-build-release 构建期 CARDS=4 对动态渲染的运行时 env 无效，
 * 生产未设 env 即回 6。且 loadHomeSeo 仍无条件 cacheLife 30/60/600，
 * 降级时 SEO 兜底可长缓存，与 #880「失败短命」形态不一致。
 * 契约：默认 2 类/每组 4 卡，env 可调（0=全量、3/6 可回滚）；
 * page.tsx 无无条件 cacheLife，SEO 按 degraded 选寿命。
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

describe("首页 SSR 瘦身默认（58q8 线①）", () => {
  const src = overlayFile("src/app/page.tsx");
  it("首屏 SSR 分类默认 2，env 可调", () => {
    expect(src).toContain("const HOME_INITIAL_SSR_CATEGORIES_DEFAULT = 2;");
    expect(src).toContain("process.env.NAVHUB_HOME_INITIAL_SSR_CATEGORIES");
  });
  it("初始每组进 flight 站点默认 6（首屏渲染 4 卡+余量，预览缺口/展开按需取全量），env 可调", () => {
    expect(src).toContain("const HOME_INITIAL_ITEMS_PER_GROUP_DEFAULT = 6;");
    expect(src).toContain("process.env.NAVHUB_HOME_INITIAL_ITEMS_PER_GROUP");
  });
  it("每组卡片默认 4，env 可调", () => {
    expect(src).toContain("const HOME_CARDS_PER_GROUP_DEFAULT = 4;");
    expect(src).toContain("process.env.NAVHUB_HOME_CARDS_PER_GROUP");
  });
  it("SEO 缓存按 degraded 选寿命，page.tsx 无无条件长缓存", () => {
    expect(src).toContain("cacheLife(homeCacheLife(degraded))");
    expect(src).not.toContain("cacheLife({ stale: 30, revalidate: 60, expire: 600 })");
  });
});

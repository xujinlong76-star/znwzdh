/**
 * 首页降级页不得长缓存（2026-12-18 根治复发）。
 * 真实旧错：loadHomeData 无条件 cacheLife 30/60/600，API 慢致 degraded
 * 兜底结果被 Next 缓存，叠加 nginx 强缓存，降级页持续命中数分钟。
 * 契约：降级/取数失败结果短命（revalidate<=5, expire<=30），正常结果保持 60s 契约；
 * page.tsx 三处缓存函数（导航/目录带/精选插件）都按结果成败选寿命。
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homeCacheLife } from "../src/lib/server/home-cache-life";

const HERE = dirname(fileURLToPath(import.meta.url));
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

describe("homeCacheLife：降级结果短命、正常结果守 60s 契约", () => {
  it("正常结果 30/60/600", () => {
    expect(homeCacheLife(false)).toEqual({ stale: 30, revalidate: 60, expire: 600 });
  });
  it("降级/失败结果 revalidate<=5 且 expire<=30", () => {
    const life = homeCacheLife(true);
    expect(life.revalidate).toBeLessThanOrEqual(5);
    expect(life.expire).toBeLessThanOrEqual(30);
    expect(life.expire).toBeGreaterThan(life.revalidate);
  });
});

describe("page.tsx 三处缓存按成败选寿命（无无条件长缓存）", () => {
  const src = overlayFile("src/app/page.tsx");
  it("导航数据按 degraded 选寿命", () => {
    expect(src).toContain("cacheLife(homeCacheLife(repaired.degraded))");
  });
  it("目录带空结果按失败选寿命", () => {
    expect(src).toContain("homeCacheLife(!categories || !counts)");
  });
  it("精选插件 null 按失败选寿命", () => {
    expect(src).toContain("homeCacheLife(result === null)");
  });
});

describe("枢纽页取数失败结果短命（2026-12-24 fixall）", () => {
  // 线上实测：/hot 正文全量 555KB 却 noindex+兜底描述、/tags 冷访 55KB
  // noindex 热访 691KB 恢复——'use cache' 无条件 30/60/600 把取数失败的
  // null 降级结果长缓存，metadata 的 noindex 壳被钉住分钟级。四枢纽页
  // 与首页同口径按成败选寿命，正常结果仍守 60s 契约。
  it("/hot 榜单计数失败短命", () => {
    expect(overlayFile("src/app/hot/page.tsx")).toContain("cacheLife(homeCacheLife(failed))");
  });
  it("/tags 标签云失败短命", () => {
    expect(overlayFile("src/app/tags/page.tsx")).toContain(
      "cacheLife(homeCacheLife(payload === null))",
    );
  });
  it("/collections 合集列表失败短命", () => {
    expect(overlayFile("src/app/collections/page.tsx")).toContain(
      "cacheLife(homeCacheLife(cols === null))",
    );
  });
  it("/category 分类总览失败短命", () => {
    expect(overlayFile("src/app/category/page.tsx")).toContain(
      "cacheLife(homeCacheLife(!data[0] || !data[1]))",
    );
  });
});

describe("分类/标签详情降级结果短命（2026-12-28 fixall）", () => {
  // 同族漏网：/category/[slug] 降级为空列表+noindex 壳、/tags/[slug]
  // 降级为空列表可索引壳，两处 load 函数无条件 30/60/600 把降级产物
  // 钉住分钟级。按成败选档，成功守 30/60/600。
  it("/category/[slug] 按 degraded/分类表失败选寿命", () => {
    const src = overlayFile("src/app/category/[slug]/category-board.tsx");
    expect(src).toContain(
      "cacheLife(homeCacheLife(result.degraded || result.categories === null))",
    );
    expect(src).not.toContain("cacheLife({ stale: 30, revalidate: 60, expire: 600 })");
  });
  it("/tags/[slug] 按站点搜索失败选寿命", () => {
    const src = overlayFile("src/app/tags/[slug]/page.tsx");
    expect(src).toContain("cacheLife(homeCacheLife(res === null))");
    expect(src).not.toContain("cacheLife({ stale: 30, revalidate: 60, expire: 600 })");
  });
});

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

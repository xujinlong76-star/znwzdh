/**
 * 视频详情页停用分类/子分类整族剔除守卫（#844，fixall 2026-12-28 20:17）。
 *
 * 真实旧错：loadVideoCatalog 不滤 enabled，详情页 matchInCategory 不查
 * cat/sub.enabled——停用分类（或停用子分类）下的视频详情仍可索引并输出
 * VideoObject JSON-LD，与 data-loader filterNavigationData、video-count
 * 可见口径、视频 sitemap 停用整族剔除（#1799）打架。
 * 修法：停用整族不匹配（页面 404、metadata noindex 兜底），相关推荐池
 * 同步剔除停用子分类条目。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const hit = candidates.find((p) => existsSync(join(p, "src", "lib", "video-seo.ts")));
  if (!hit) throw new Error("无法定位 web-overlay 根目录");
  return hit;
}

const pageSrc = readFileSync(
  join(overlayRoot(), "src", "app", "videos", "v", "[id]", "page.tsx"),
  "utf8",
);

describe("视频详情页停用分类整族剔除", () => {
  it("停用分类整族不匹配", () => {
    expect(pageSrc).toContain("if (cat.enabled === false) return null");
  });

  it("停用子分类整族跳过且不进相关推荐池", () => {
    expect(pageSrc).toContain("if (sub.enabled === false) continue");
    expect(pageSrc).toContain(".filter((s) => s.enabled !== false)");
  });
});

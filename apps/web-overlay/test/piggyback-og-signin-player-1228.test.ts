import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 2026-12-28 搭车修三项守卫（fixall 09:47 轮）：
 * 1. tags OG 卡取数必须与标签页同口径：status=active 下推中枢，
 *    否则 limit=100 先截断再内存过滤，分享卡站点数少报。
 * 2. signin 页只许一个 h1（此前 sr-only 与可见 h1 同文重复）。
 * 3. VideoObject JSON-LD 的 SSR origin 不得写死 localhost，
 *    否则结构化数据指向本机地址（线上实证）。
 */
const OVERLAY = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(resolve(OVERLAY, rel), "utf8");

describe("搭车修守卫 2026-12-28", () => {
  it("tags OG 卡 status=active 下推", () => {
    const src = read("src/app/tags/[slug]/opengraph-image.tsx");
    expect(src).toContain("/api/search?q=&status=active&tag=");
  });
  it("signin 页单 h1", () => {
    const src = read("src/app/auth/signin/page.tsx");
    expect(src.match(/<h1[\s>]/g)?.length ?? 0).toBe(1);
  });
  it("player JSON-LD SSR origin 非 localhost", () => {
    const src = read("src/components/video-player-page.tsx");
    expect(src).not.toContain("https://localhost:3000");
    expect(src).toContain("https://www.58q8.com");
  });
});

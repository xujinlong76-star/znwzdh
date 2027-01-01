import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 可索引枢纽页 meta description 长度守卫第三批（2026-12-24 每小时维护，#844）。
 *
 * 线上实测（2026-12-24 01:3x CST，线上 build 4bfe8e98）三页摘要过短：
 * /weather 43 字、/privacy 35 字、/terms 24 字；#1423 已覆盖
 * /collections、/tags、/marketplace，#1425 覆盖 /videos、/sites、/drama。
 * 三页均为 sitemap 静态清单内的可索引页，摘要过短浪费搜索结果展示面。
 * /brief 描述合成函数位于 lib/seo/site-description.ts，与在途 #1414
 * 同文件，本批避让、待其合入后另行治理。
 * 本守卫锁三处 description 字面量（og/twitter 经 pageShareMetadata 同源）长度下限。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const OVERLAY = resolve(HERE, "..");

const CASES: Array<{ rel: string; min: number }> = [
  { rel: "src/app/weather/page.tsx", min: 60 },
  { rel: "src/app/privacy/page.tsx", min: 60 },
  { rel: "src/app/terms/page.tsx", min: 60 },
];

describe("枢纽页 meta description 第三批不回退为占位短句", () => {
  for (const { rel, min } of CASES) {
    it(rel + " 的 description >= " + min + " 字", () => {
      const p = resolve(OVERLAY, rel);
      if (!existsSync(p)) throw new Error("找不到 overlay 文件：" + p);
      const src = readFileSync(p, "utf8");
      const found = [...src.matchAll(/const description = '([^']+)'/g)].map(
        (m) => m[1],
      );
      expect(found.length).toBeGreaterThan(0);
      for (const d of found) {
        expect(d.length, rel + " 描述过短：" + d).toBeGreaterThanOrEqual(min);
      }
    });
  }
});

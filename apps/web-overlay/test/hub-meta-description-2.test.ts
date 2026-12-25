import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 可索引枢纽页 meta description 长度守卫第二批（2026-12-24 fixall 01:17，#844）。
 *
 * 线上实测（2026-12-24 01:2x CST，线上 build 4bfe8e98）三页摘要过短：
 * /videos 34 字、/sites 41 字、/drama 49 字；#1423 已覆盖
 * /collections、/tags、/marketplace，本批补齐其余可索引枢纽页。
 * /brief 描述合成函数位于 lib/seo/site-description.ts，与在途 #1414
 * 同文件，本批避让、待其合入后另行治理。
 * 本守卫锁三处 description 字面量（含 og/twitter 同源副本）长度下限。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const OVERLAY = resolve(HERE, "..");

const CASES: Array<{ rel: string; pattern: RegExp; min: number }> = [
  {
    rel: "src/app/videos/page.tsx",
    pattern: /description:\s*'([^']+)'/g,
    min: 50,
  },
  {
    rel: "src/app/sites/sites-directory.tsx",
    pattern: /sitesPageDescription[\s\S]*?\?\s*'([^']+)'/g,
    min: 50,
  },
  {
    rel: "src/app/drama/page.tsx",
    pattern: /`([^`]*短剧平台入口[^`]*)`/g,
    min: 55,
  },
];

describe("枢纽页 meta description 第二批不回退为占位短句", () => {
  for (const { rel, pattern, min } of CASES) {
    it(rel + " 的 description 均 >= " + min + " 字", () => {
      const p = resolve(OVERLAY, rel);
      if (!existsSync(p)) throw new Error("找不到 overlay 文件：" + p);
      const src = readFileSync(p, "utf8");
      const found = [...src.matchAll(pattern)].map((m) => m[1]);
      expect(found.length).toBeGreaterThan(0);
      for (const d of found) {
        // 模板字面量里的 ${...} 占位按渲染后数字计，长度只会更长
        expect(d.length, rel + " 描述过短：" + d).toBeGreaterThanOrEqual(min);
      }
    });
  }
});

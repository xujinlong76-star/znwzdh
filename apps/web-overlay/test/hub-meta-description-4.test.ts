import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 可索引枢纽页 meta description 长度守卫第四批（2026-12-24 fixall，#844）。
 *
 * 线上实测（2026-12-24 01:47 CST，线上 build 4bfe8e98）三页摘要过短：
 * /about 50 字、/graph 54 字、/category 约 50 字；#1423/#1425/#1426
 * 前三批未覆盖此三页。/hot（49 字）描述合成在 lib/seo/site-description.ts，
 * 与在途 #1414 同文件，本批避让；/brief（38 字）同因避让。
 * 本守卫锁三处 description 字面量（og/twitter 经 pageShareMetadata 同源）
 * 长度下限；/category 为模板字面量，占位符按 1 字计渲染长度。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const OVERLAY = resolve(HERE, "..");

const CASES: Array<{ rel: string; min: number }> = [
  { rel: "src/app/about/page.tsx", min: 60 },
  { rel: "src/app/graph/page.tsx", min: 60 },
  { rel: "src/app/category/page.tsx", min: 60 },
];

describe("枢纽页 meta description 第四批不回退为占位短句", () => {
  for (const { rel, min } of CASES) {
    it(rel + " 的 description >= " + min + " 字", () => {
      const p = resolve(OVERLAY, rel);
      if (!existsSync(p)) throw new Error("找不到 overlay 文件：" + p);
      const src = readFileSync(p, "utf8");
      const found = [
        ...src.matchAll(/const description = '([^']+)'/g),
        ...src.matchAll(/const description = `([^`]+)`/g),
      ].map((m) => m[1].replace(/\$\{[^}]+\}/g, "5"));
      expect(found.length).toBeGreaterThan(0);
      for (const d of found) {
        expect(d.length, rel + " 描述过短：" + d).toBeGreaterThanOrEqual(min);
      }
    });
  }
});

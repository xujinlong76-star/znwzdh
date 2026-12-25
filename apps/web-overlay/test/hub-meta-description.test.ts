import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 枢纽页 meta description 长度守卫（2026-12-24 每小时维护，#844）。
 *
 * 线上实测三页摘要过短：/collections 10 字、/tags 22 字、
 * /marketplace 24 字——搜索结果摘要面信息量不足、主题词缺位，
 * 其余枢纽页为 34–161 字。本守卫锁三页全部 description 字面量
 * （含 pageShareMetadata 的 og/twitter 同源副本与 marketplace 的
 * const 形态）长度下限，防回退到一句话占位描述。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const OVERLAY = resolve(HERE, "..");

const HUB_FILES = [
  "src/app/collections/layout.tsx",
  // page 级 generateMetadata 覆盖 layout：实际渲染层必须同扫，
  // 否则只改 layout 时守卫假绿、线上仍是短描述（2026-12-25 fixall）。
  "src/app/collections/page.tsx",
  "src/app/tags/page.tsx",
  "src/app/marketplace/layout.tsx",
  "src/app/marketplace/page.tsx",
];

function descriptionsOf(rel: string): string[] {
  const p = resolve(OVERLAY, rel);
  if (!existsSync(p)) throw new Error("找不到 overlay 文件：" + p);
  const src = readFileSync(p, "utf8");
  const found: string[] = [];
  for (const m of src.matchAll(/description:\s*'([^']+)'/g)) found.push(m[1]);
  for (const m of src.matchAll(/const \w*[Dd]escription = '([^']+)'/g)) found.push(m[1]);
  return found;
}

describe("枢纽页 meta description 不回退为占位短句", () => {
  for (const rel of HUB_FILES) {
    it(rel + " 的 description 均 >= 50 字", () => {
      const descriptions = descriptionsOf(rel);
      expect(descriptions.length).toBeGreaterThan(0);
      for (const d of descriptions) {
        expect(d.length, rel + " 描述过短：" + d).toBeGreaterThanOrEqual(50);
      }
    });
  }
});

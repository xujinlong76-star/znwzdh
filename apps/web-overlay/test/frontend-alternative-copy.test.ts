/**
 * 前端平替宣称收窄守卫（292 ISSUES 遗留，与 261/292 分级口径一致）。
 *
 * 非 A 级（权重预设排序 / 同分类候选）不宣称最佳/精准同款/直接替代品/健康：
 * B 级只称「同类替代」、C 级只称「同类站点」；A 级 relations 的
 * 「对标平替/认证平替」与双核验硬门的「首选平替」不在本守卫禁用列。
 * 只锁文案与权重数值不变（零门槛逻辑改动），不锁像素。
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, "/");
    return s.includes("/web-overlay/") || s.endsWith("/web-overlay");
  };
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录");
  return hit;
}

const ROOT = overlayRoot();
const helpers = readFileSync(join(ROOT, "src/lib/similar-helpers.ts"), "utf8");
const jobs = readFileSync(join(ROOT, "src/app/admin/jobs/page.tsx"), "utf8");

const BANNED = ["最佳平替", "最佳替代", "精准同款", "直接替代品", "健康替代品", "同款平替"];

function walkSrc(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkSrc(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe("前端平替宣称收窄", () => {
  it("overlay src 全域无非 A 级强宣称词", () => {
    const hits: string[] = [];
    for (const file of walkSrc(join(ROOT, "src"))) {
      const text = readFileSync(file, "utf8");
      for (const word of BANNED) {
        if (text.includes(word)) hits.push(`${file.slice(ROOT.length + 1)}: ${word}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("similar 权重预设只称同类替代/同类站点，且权重数值零改动", () => {
    expect(helpers).toContain("label: '同类替代优先'");
    expect(helpers).toContain("优先功能相近的同类替代候选（非 A 级对标平替宣称）");
    expect(helpers).toContain("兼顾同品类同类站点与优质延伸");
    // 零逻辑改动：三档权重向量与收窄前逐值一致
    expect(helpers).toContain("weights: { category: 28, semantic: 27, tags: 23, graph: 14, facets: 8 }");
    expect(helpers).toContain("weights: { category: 34, semantic: 18, tags: 30, graph: 4, facets: 14 }");
    expect(helpers).toContain("weights: { category: 10, semantic: 38, tags: 16, graph: 30, facets: 6 }");
  });

  it("admin/jobs 死链自愈只称同类替代候选，不冒充健康/可用宣称", () => {
    expect(jobs).toContain("基于图谱匹配同类替代候选（未做新鲜巡检可用宣称）");
  });
});

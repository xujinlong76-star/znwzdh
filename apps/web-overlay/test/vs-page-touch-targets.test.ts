import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * /vs 对比页触控目标守卫（2026-12-17 全仓复扫收口）。
 *
 * 背景：全仓复扫剩余 <44px 触控目标，/vs 单页 8 处渲染目标为最小实施簇
 * （自包含、不撞设计师字母簇 / 性能 LCP 簇 / 内容 navigation 簇）。
 *
 * 锁三件事（机制断言，不钉字面量）：
 *   1. 三个按钮型 CTA（前往相似中心 / 进入对比台 / 在对比工作台打开）
 *      必须 min-h-11（44px）；
 *   2. 五个裸文本链代码位（表头站点标题、左右两列「官网」「详评」）
 *      必须用 ::after -inset 隐形扩命中区到 ≥44px；
 *   3. 装饰性 SiteFavicon（w-6 h-6）不是触控目标，保持不动。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find(
    (p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p),
  );
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

const SRC = "src/app/vs/[pair]/page.tsx";
const src = overlayFile(SRC);

/** 扫出页面里所有 Link/<a> 交互元素（含跨行开标签），锚点文本在元素内才算命中 */
function interactiveBlocks(): string[] {
  const re = /<(?:Link|a)\b[^>]*>[\s\S]*?<\/(?:Link|a)>/g;
  return [...src.matchAll(re)].map((m) => m[0]);
}

const BLOCKS = interactiveBlocks();
expect(BLOCKS.length, "/vs 页应至少有 8 个交互元素（3 CTA + 5 文本链代码位）").toBeGreaterThanOrEqual(8);

const INVISIBLE_HIT = [
  "after:absolute",
  "after:-inset-y-3.5",
  "after:-inset-x-1.5",
  "after:content-['']",
];

describe("/vs 对比页：按钮型 CTA 触控尺寸", () => {
  const ctaLabels = ["前往相似网站与平替中心", "进入多站自由对比台", "在对比工作台打开"];
  for (const label of ctaLabels) {
    it(`「${label}」min-h-11（44px）`, () => {
      const hit = BLOCKS.filter((b) => b.includes(label));
      expect(hit.length, `CTA ${label} 未找到`).toBeGreaterThanOrEqual(1);
      for (const b of hit) {
        expect(b, `CTA ${label} 缺 min-h-11`).toContain("min-h-11");
      }
    });
  }
});

describe("/vs 对比页：裸文本链隐形扩命中区", () => {
  it("表头站点标题链（左右两列同一代码位）带 ::after 扩区", () => {
    const hit = BLOCKS.filter((b) => b.includes("hover:text-primary hover:underline"));
    expect(hit.length, "站点标题代码位未找到").toBeGreaterThanOrEqual(1);
    for (const b of hit) {
      for (const token of INVISIBLE_HIT) {
        expect(b, `站点标题链缺 ${token}`).toContain(token);
      }
    }
  });

  it("「官网」外链（左右两列）各带 ::after 扩区", () => {
    const hits = BLOCKS.filter((b) => b.includes("官网"));
    expect(hits.length, "官网外链应至少 2 处（左右两列）").toBeGreaterThanOrEqual(2);
    for (const b of hits) {
      for (const token of INVISIBLE_HIT) {
        expect(b, `官网链缺 ${token}`).toContain(token);
      }
    }
  });

  it("「详评」链（左右两列）各带 ::after 扩区", () => {
    const hits = BLOCKS.filter((b) => b.includes("详评"));
    expect(hits.length, "详评链应至少 2 处（左右两列）").toBeGreaterThanOrEqual(2);
    for (const b of hits) {
      for (const token of INVISIBLE_HIT) {
        expect(b, `详评链缺 ${token}`).toContain(token);
      }
    }
  });
});

describe("/vs 对比页：装饰性 favicon 不属触控目标", () => {
  it("SiteFavicon 保持 w-6 h-6（不入触控改造范围）", () => {
    expect(src).toContain("w-6 h-6");
  });
});

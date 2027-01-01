import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * noindex 空壳不输出 BreadcrumbList/ItemList 守卫（2026-12-24，#844）。
 *
 * 背景：合集/公开页三页的 generateMetadata 对空态（空合集、空清单、
 * 归一后 0 站点）与降级壳同口径 noindex,follow，但面包屑此前只看
 * 取数成功（jsonLd={ok}），空壳仍输出 BreadcrumbList（合集/公开页
 * 还有空 ItemList）给薄页背书，与 #1463/#1481 同族漏网。
 * 锁的不变量：jsonLd 与 ItemList 跟随可索引判定（ok 且非空），
 * 与 metadata 同公式；条目恢复后自动恢复输出。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** 与 hub-breadcrumbs.test.ts 同款双候选解析：overlay 原位与 apps/web 镜像都能命中 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

describe("noindex 空壳结构化数据同步关闭", () => {
  it("合集/公开页/对照分享三页 jsonLd 跟随可索引判定（ok 且非空）", () => {
    const cases: Array<[string, string]> = [
      ["src/app/collections/[slug]/page.tsx", "sites"],
      ["src/app/pub/[slug]/page.tsx", "items"],
      ["src/app/pub/compare/[slug]/page.tsx", "items"],
    ];
    for (const [rel, list] of cases) {
      const src = overlayFile(rel);
      expect(src).toContain(`jsonLd={ok && ${list}.length > 0}`);
      expect(src).not.toContain("jsonLd={ok}");
    }
  });

  it("ItemList 同步：空清单不输出空列表结构化数据", () => {
    expect(overlayFile("src/app/collections/[slug]/page.tsx")).toContain(
      "origin && ok && sites.length > 0",
    );
    expect(overlayFile("src/app/pub/[slug]/page.tsx")).toContain(
      "origin && ok && items.length > 0",
    );
  });
});

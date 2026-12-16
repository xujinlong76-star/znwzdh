import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 平替区 SSR 守卫（战略轮次 1，2026-12-16）。
 *
 * 背景：relations 此前只在客户端 useEffect 里拉，平替区与决策卡
 * 「平替与同类替代」不进 SSR HTML——「X 平替」高意图查询在站内
 * 没有可索引、可被 AI 答案引用的承接面（同行 Toolify 的平替页
 * 正是程序化承接这一意图，我方以真实关系数据直出取胜）。
 *
 * 锁定三条不变量：
 *   1. page 服务端并发预载 relations 并以 initialRelations 下发；
 *   2. 客户端岛以 initialRelations 为初值，预载成功且非重试时不重复拉取；
 *   3. 取数失败（null）与确认无关系（[]）不混同：null 才回退客户端拉取。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

describe("平替区 SSR：relations 服务端预载", () => {
  it("page 预载 relations 并下发 initialRelations", () => {
    const src = overlayFile("src/app/site/[id]/page.tsx");
    expect(src).toContain("import { loadSiteRelations } from '@/lib/server/site-relations'");
    expect(src).toContain("loadSiteRelations(site.id)");
    expect(src).toContain("initialRelations={relations}");
  });

  it("服务端取数失败回 null、确认无关系回数组，两者不混同", () => {
    const src = overlayFile("src/lib/server/site-relations.ts");
    expect(src).toContain("Array.isArray(body.all)");
    expect(src).toContain("return null");
    expect(src).toContain("return body.all");
  });

  it("客户端岛以预载为初值，预载成功且非重试时不重复拉取", () => {
    const src = overlayFile("src/components/site-detail-view.tsx");
    expect(src).toContain("useState<HubSiteRelation[]>(initialRelations ?? [])");
    expect(src).toContain("if (initialRelations !== null && reloadToken === 0) return");
  });
});

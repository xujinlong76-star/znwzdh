/**
 * /hot 插件四榜瘦身投影守卫（fixall 2026-12-24 05:17，#844）：
 * 线上 /hot flight 实测含插件 manifest.payload 全文（主题 tokens 等），
 * 四榜 20 条完整 HubPluginItem 过 RSC 边界。服务端取数走 view=card +
 * projectMarketplaceCard 边界投影，客户端重取走 fetchMarketplaceCards，
 * PluginRankGroups 类型收窄为 MarketplaceCard[]——manifest 不再进 flight。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

describe("/hot 插件四榜投影", () => {
  it("服务端四榜取数带 view=card 且过 projectMarketplaceCard 边界", () => {
    const page = overlaySource("src/app/hot/page.tsx");
    expect(page.match(/view=card/g)?.length).toBeGreaterThanOrEqual(4);
    expect(page).toContain(".map(projectMarketplaceCard)");
    expect(page).not.toContain("HubPluginItem[]");
  });

  it("客户端重取走 fetchMarketplaceCards，不再拉完整 HubPluginItem", () => {
    const view = overlaySource("src/app/hot/hot-view.tsx");
    expect(view.match(/fetchMarketplaceCards\(/g)?.length).toBe(4);
    expect(view).not.toContain("fetchPlugins(");
  });

  it("PluginRankGroups 类型为 MarketplaceCard[]", () => {
    const rankings = overlaySource("src/lib/plugins/marketplace-rankings.ts");
    expect(rankings).toContain("trending: MarketplaceCard[]");
    expect(rankings).not.toContain("HubPluginItem[]");
  });
});

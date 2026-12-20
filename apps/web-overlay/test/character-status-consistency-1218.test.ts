import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isCheckedHealthFailure, isHealthChecked } from "../src/lib/site-health";

/**
 * 2026-12-18 人工测试 P1（Character.AI）：搜索/速览徽标与详情巡检状态分裂。
 * 公网实测：search health={ok:false,lastCheckedAt:null}（列默认值），
 * decision health={ok:null,freshness:"unchecked"}。未巡检绝不能被读成
 * 「巡检失败/快照自愈」；单一状态源 = lastCheckedAt 有值才谈 ok。
 */
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("单一状态源：未巡检不是失败", () => {
  it("ok:false + lastCheckedAt:null = 未巡检，非已检失败", () => {
    const h = { ok: false, httpStatus: null, latencyMs: null, lastCheckedAt: null };
    expect(isHealthChecked(h)).toBe(false);
    expect(isCheckedHealthFailure(h)).toBe(false);
  });
  it("已巡检且 ok:false 才是已检失败", () => {
    expect(isCheckedHealthFailure({ ok: false, lastCheckedAt: 1797490723177 })).toBe(true);
    expect(isCheckedHealthFailure({ ok: true, lastCheckedAt: 1797490723177 })).toBe(false);
    expect(isHealthChecked(null)).toBe(false);
  });
  it("速览哨兵横幅只认已检失败，不裸读 ok===false", () => {
    const peek = read("../src/components/site-peek-dialog.tsx");
    expect(peek).toContain("isCheckedHealthFailure(item.health)");
    expect(peek).not.toContain("item.health && item.health.ok === false");
    // AI 透视门槛（需海外网络）不是巡检结论，须明示来源
    expect(peek).toContain("AI 透视门槛（非巡检）");
  });
});

describe("详情一致性", () => {
  it("收录不足 1 天不写「已维护 0 天」", () => {
    const detail = read("../src/components/site-detail-view.tsx");
    expect(detail).toContain("收录不足 1 天");
    expect(detail).not.toContain("已维护 ${archivedForDays} 天");
  });
  it("无截图占位带暂无截图 aria，不冒充界面截图 alt", () => {
    // 2026-12-20（双风格打磨与上游 1218 合并）：详情页已由 SiteScreenshot 承担「无截图真实占位」，
    // 决策卡不再重复渲染第二个「暂无截图」（详情页出现双占位、首屏空白过大）。
    // 原断言“决策卡含占位 aria”按新行为改写，不删守卫：占位 aria 必须在 SiteScreenshot，
    // 决策卡只在有真图时渲染截图，且真图 alt 仍是「界面截图」，绝不用占位冒充。
    const shotComp = read("../src/components/site-screenshot.tsx");
    expect(shotComp).toContain("${title} 暂无截图");
    expect(shotComp).toContain("${title} 界面截图");
    const kit = read("../src/components/site-decision-kit.tsx");
    expect(kit).toContain("alt={`${site.title} 界面截图`}");
    expect(kit).not.toContain("alt={`${site.title} 暂无截图`}");
    expect(kit).not.toContain("aria-label={`${site.title} 暂无截图`}");
  });
  it("收藏后站内收藏数随本地收藏态刷新", () => {
    const kit = read("../src/components/site-decision-kit.tsx");
    expect(kit).toContain("useIsFavorite(site.id)");
    expect(kit).toContain("displayFavoritesCount");
  });
  it("取消收藏文案说清进收藏回收站、站点未删除", () => {
    const btn = read("../src/components/favorite-button.tsx");
    expect(btn).toContain("收藏回收站");
    expect(btn).toContain("站点本身未删除");
  });
});

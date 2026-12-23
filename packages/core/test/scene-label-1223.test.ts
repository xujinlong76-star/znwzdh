/**
 * 详情场景错标守卫（2026-12-23 深扫 s2：Facebook/YouTube/Google Earth
 * Studio「应用场景」全标开发编程）。
 * 根因：getEnhancedSiteData 对未知站兜底 workspaces=["dev","efficiency"]，
 * rowToSite 把 workspaces 注入 facets.scene，efficiency 不在场景词表被隐藏、
 * 只剩 dev 显示。守卫钉死：未知站不猜场景、旧兜底签名可识别、
 * workspaces→scene 归一（efficiency→productivity、只留受控值）。
 */
import { describe, expect, it } from "vitest";
import { getEnhancedSiteData } from "../src/ecosystem.ts";
import { isLegacySceneFallback, normalizeSceneValues } from "../src/facets.ts";

describe("详情场景错标守卫", () => {
  it("未知站（社交/视频/地图）不兜底开发编程", () => {
    for (const [url, title] of [
      ["https://www.facebook.com/", "Facebook"],
      ["https://www.youtube.com/", "YouTube"],
      ["https://earth.google.com/studio/", "Google Earth Studio"],
    ] as const) {
      const data = getEnhancedSiteData(url, title);
      expect(data.workspaces ?? []).not.toContain("dev");
      expect(data.workspaces ?? []).toEqual([]);
    }
  });

  it("弱信号标题（含图/icon/ui）不猜设计创意", () => {
    expect(getEnhancedSiteData("https://maps.example.com/", "地图与图标大全").workspaces ?? []).toEqual([]);
  });

  it("旧兜底签名 [dev,efficiency] 可识别，策划值不误伤", () => {
    expect(isLegacySceneFallback(["dev", "efficiency"])).toBe(true);
    expect(isLegacySceneFallback(["efficiency", "dev"])).toBe(true);
    expect(isLegacySceneFallback(["dev"])).toBe(false);
    expect(isLegacySceneFallback(["ai", "dev", "efficiency"])).toBe(false);
    expect(isLegacySceneFallback([])).toBe(false);
    expect(isLegacySceneFallback(undefined)).toBe(false);
  });

  it("workspaces→scene 归一：efficiency→productivity、未知值丢弃、去重", () => {
    expect(normalizeSceneValues(["efficiency", "content"])).toEqual(["productivity", "content"]);
    expect(normalizeSceneValues(["dev", "bogus", "dev"])).toEqual(["dev"]);
    expect(normalizeSceneValues(undefined)).toEqual([]);
  });
});

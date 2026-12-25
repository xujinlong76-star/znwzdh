/**
 * 标签 ↔ pricing 覆盖表定义性矛盾守卫（5397 备稿 / 5474 核查 / 5486 实施）。
 *
 * 抓（定义性矛盾，标签语义与分面值不能同真）：
 *   override=free × 标签含「免费额度/免费版」——有免费额度即有额度外付费墙，
 *     与 free「完全免费、无功能截留」互斥（pricing.ts freemium 强信号明文含
 *     「免费额度/免费版」且序在 free 前）；
 *   override=paid × 标签含「免费」——paid 为纯付费，免费标签证明有免费层。
 * 不抓（实测正常共存，抓了即误报；绑定 ca479c87，5474 复现）：
 *   freemium × 免费额度 160 / × 免费 8（一致或免费层简称）；
 *   free × 免费 158（一致）；
 *   open_source × 免费额度/免费在 override 口径为 0/0（5397 注释的 11/4 是
 *     规则派生值、非 override，5474 订正；本守卫只查 override）。
 * 规则派生值不查：规则序已保证「免费额度」先判 freemium；free-rule ×
 * 「免费使用」33 站是独立问题，待标签解耦后再扩（扩前先在该 33 站证红）。
 *
 * R7 证红：本守卫在基线 ca479c87 上失败清单恰 46 站（free×免费额度 16 +
 * paid×免费类 30，5486 guard-red.out）；46 站校准后转绿（guard-green.out）。
 * 人工隔离 1 站：淘宝闪购（taobaoshangou.ele.me，交易平台口径待人工定案）
 * 已删 override 落 unknown，不维持错误 paid、不预判 free；定案入表时同步
 * 改本文件隔离断言与 pricing.test.ts 未标注基线。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pricingOverrideKey, type PricingOverride } from "../src/pricing.ts";

const PRICING_OVERRIDES = JSON.parse(
  readFileSync(fileURLToPath(new URL("../src/pricing-overrides.json", import.meta.url)), "utf8"),
) as Record<string, PricingOverride>;

const nav = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../../apps/web-overlay/src/navsphere/content/navigation.json", import.meta.url)),
    "utf8",
  ),
) as {
  navigationItems: Array<{
    subCategories: Array<{ items: Array<{ title: string; href: string; tags?: string[] }> }>;
  }>;
};
const sites = nav.navigationItems.flatMap((c) => c.subCategories.flatMap((s) => s.items));

const FREEMIUM_TAG = /免费额度|免费版/;

describe("标签 ↔ pricing 覆盖表一致性", () => {
  it("无定义性矛盾：free 不带免费额度/免费版标签，paid 不带免费标签", () => {
    const violations: string[] = [];
    let checked = 0;
    for (const site of sites) {
      const ov = PRICING_OVERRIDES[pricingOverrideKey(site.href) ?? ""];
      if (!ov) continue;
      checked++;
      const tags = site.tags ?? [];
      if (ov.pricing === "free" && tags.some((t) => FREEMIUM_TAG.test(t))) {
        violations.push(`${site.title} free×免费额度`);
      }
      if (ov.pricing === "paid" && tags.some((t) => t.includes("免费"))) {
        violations.push(`${site.title} paid×免费标签`);
      }
    }
    // 防空转：守卫必须真扫过覆盖命中的站点（基线命中 1196，校准后 1195）。
    expect(checked).toBeGreaterThan(1000);
    expect(violations).toEqual([]);
  });

  it("人工隔离站淘宝闪购无 override（落 unknown，待口径定案）", () => {
    expect(PRICING_OVERRIDES["taobaoshangou.ele.me"]).toBeUndefined();
  });
});

/**
 * 国内直连承接页守卫（SEO B 线，2026-12-17）。
 *
 * 三层：
 * 1. 快照漂移：cn-direct-snapshot 与 @navhub/core CURATED_TOOL_FACTS
 *    逐项一致（web 运行时不能 import core，快照过期必须在这里红）。
 *    快照过期时：node scripts/generate-cn-direct-snapshot.mjs 重新生成。
 * 2. 筛选口径：direct 四条件（verified/direct/https 来源+日期/证据
 *    范围 note）、过期降级、pending 不混排、收录门槛。
 * 3. 页面与 sitemap：canonical/直答/无假评分、条件收录同频。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CURATED_TOOL_FACTS,
  PROMO_PRICE_TTL_DAYS,
  TOOL_FACT_TTL_DAYS,
} from "@navhub/core";
import {
  CN_AVAILABILITY_TTL_DAYS,
  CN_DIRECT_SNAPSHOT,
  CN_FACT_TTL_DAYS,
  CN_PROMO_PRICE_TTL_DAYS,
  type CnDirectSnapshotEntry,
} from "@/lib/cn-direct-snapshot";
import {
  MIN_INDEXABLE_DIRECT,
  cnDirectDescription,
  cnDirectDirectAnswer,
  cnDirectTitle,
  hasDirectEvidence,
  selectCnDirect,
  startingPriceLabel,
  verifiedText,
} from "@/lib/cn-direct";
import { cnDirectEntries } from "@/lib/seo/sitemap-entries";

const NOW = new Date("2026-12-17T12:00:00Z");

function factShape(fact: {
  value?: unknown;
  status: string;
  sourceUrl?: string;
  sourceType?: string;
  verifiedAt?: string;
  note?: string;
}) {
  return {
    value: fact.value ?? null,
    status: fact.status,
    sourceUrl: fact.sourceUrl ?? null,
    sourceType: fact.sourceType ?? null,
    verifiedAt: fact.verifiedAt ?? null,
    note: fact.note ?? null,
  };
}

describe("cn-direct 快照与 @navhub/core 一致", () => {
  it("条数、顺序、key/name 与 CURATED_TOOL_FACTS 相同", () => {
    expect(CN_DIRECT_SNAPSHOT.map((e) => e.key)).toEqual(
      CURATED_TOOL_FACTS.map((r) => r.key),
    );
    expect(CN_DIRECT_SNAPSHOT.map((e) => e.name)).toEqual(
      CURATED_TOOL_FACTS.map((r) => r.name),
    );
  });

  it("每条 cnAvailability 信封与 core 逐项一致，TTL 同源", () => {
    expect(CN_AVAILABILITY_TTL_DAYS).toBe(TOOL_FACT_TTL_DAYS.cnAvailability);
    for (const record of CURATED_TOOL_FACTS) {
      const snap = CN_DIRECT_SNAPSHOT.find((e) => e.key === record.key);
      expect(snap, `快照缺 ${record.key}`).toBeDefined();
      expect(snap!.cnAvailability).toEqual(factShape(record.cnAvailability));
    }
  });

  it("direct 条目的其余核验字段与 core 一致；pending 条目不带", () => {
    for (const record of CURATED_TOOL_FACTS) {
      const snap = CN_DIRECT_SNAPSHOT.find((e) => e.key === record.key)!;
      const isDirect =
        record.cnAvailability.value === "direct" &&
        record.cnAvailability.status === "verified";
      if (isDirect) {
        expect(snap.pricingModel).toEqual(factShape(record.pricingModel));
        expect(snap.freeQuota).toEqual(factShape(record.freeQuota));
        expect(snap.startingPrice).toEqual(factShape(record.startingPrice));
        expect(snap.commercialUse).toEqual(factShape(record.commercialUse));
        expect(snap.chineseSupport).toEqual(factShape(record.chineseSupport));
      } else {
        expect(snap.pricingModel).toBeUndefined();
      }
    }
  });
});

describe("selectCnDirect 筛选口径", () => {
  it("2026-12-17 整合实测：30 条样本、10 direct、20 pending、达收录门槛", () => {
    const selection = selectCnDirect(CN_DIRECT_SNAPSHOT, NOW);
    expect(selection.total).toBe(30);
    expect(selection.direct).toHaveLength(10);
    expect(selection.pending).toHaveLength(20);
    expect(selection.staleDirect).toHaveLength(0);
    expect(selection.indexable).toBe(true);
    expect(selection.oldestVerifiedAt).toBe("2026-12-17");
    expect(selection.newestVerifiedAt).toBe("2026-12-17");
    for (const entry of selection.direct) {
      expect(hasDirectEvidence(entry)).toBe(true);
      expect(entry.cnAvailability.note?.trim().length).toBeGreaterThan(0);
    }
  });

  it("整合三项国内入口入选 direct，pending 字段不写成事实", () => {
    const keys = CN_DIRECT_SNAPSHOT.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    const selection = selectCnDirect(CN_DIRECT_SNAPSHOT, NOW);
    for (const key of ["hailuoai.com", "vidu.cn", "hunyuan.tencent.com"]) {
      const entry = selection.direct.find((e) => e.key === key);
      expect(entry, key).toBeDefined();
      expect(entry!.commercialUse?.status, key).toBe("pending");
      expect(entry!.commercialUse?.value, key).toBeNull();
    }
    const hailuo = selection.direct.find((e) => e.key === "hailuoai.com")!;
    expect(hailuo.freeQuota?.status).toBe("pending");
    expect(startingPriceLabel(hailuo, NOW)).toContain("iOS 内购口径");
    const vidu = selection.direct.find((e) => e.key === "vidu.cn")!;
    expect(vidu.startingPrice?.status).toBe("pending");
    expect(startingPriceLabel(vidu, NOW)).toBeNull();
    const hunyuan = selection.direct.find((e) => e.key === "hunyuan.tencent.com")!;
    expect(hunyuan.startingPrice?.status).toBe("pending");
    expect(startingPriceLabel(hunyuan, NOW)).toBeNull();
    // 全球三项不叠加，维持 30 条上限
    for (const key of ["elevenlabs.io", "suno.com", "canva.com"])
      expect(keys).not.toContain(key);
  });

  it("verified direct 无证据范围 note 被挡下（不依赖 #845 合并）", () => {
    const entry = structuredClone(
      CN_DIRECT_SNAPSHOT.find((e) => e.key === "klingai.com")!,
    ) as CnDirectSnapshotEntry;
    entry.cnAvailability.note = "   ";
    const selection = selectCnDirect([entry], NOW);
    expect(selection.direct).toHaveLength(0);
    expect(selection.pending).toHaveLength(0);
  });

  it("无效日历日期（如 2026-02-31）不能通过 direct 证据或新鲜度检查", () => {
    const entry = structuredClone(
      CN_DIRECT_SNAPSHOT.find((e) => e.key === "klingai.com")!,
    ) as CnDirectSnapshotEntry;
    entry.cnAvailability.verifiedAt = "2026-02-31";
    const selection = selectCnDirect([entry], new Date("2026-03-01T00:00:00Z"));
    expect(hasDirectEvidence(entry)).toBe(false);
    expect(selection.direct).toHaveLength(0);
    expect(selection.indexable).toBe(false);
  });

  it("核验日期恰好达到 30 天 TTL 时立即降级", () => {
    const entry = structuredClone(
      CN_DIRECT_SNAPSHOT.find((e) => e.key === "klingai.com")!,
    ) as CnDirectSnapshotEntry;
    const selection = selectCnDirect([entry], new Date("2027-01-16T00:00:00Z"));
    expect(selection.direct).toHaveLength(0);
    expect(selection.staleDirect).toHaveLength(1);
  });

  it("过期 direct 降级待复核；全过期则不收录", () => {
    const later = new Date("2027-02-01T00:00:00Z"); // 核验后 46 天 > TTL 30
    const selection = selectCnDirect(CN_DIRECT_SNAPSHOT, later);
    expect(selection.direct).toHaveLength(0);
    expect(selection.staleDirect).toHaveLength(10);
    expect(selection.indexable).toBe(false);
    expect(cnDirectTitle(selection)).toContain("待复核");
    expect(cnDirectDirectAnswer(selection)).toContain("暂不给出");
  });

  it("新鲜 direct 低于门槛不收录", () => {
    const few = CN_DIRECT_SNAPSHOT.filter(
      (e) => e.cnAvailability.value === "direct",
    ).slice(0, MIN_INDEXABLE_DIRECT - 1);
    expect(selectCnDirect(few, NOW).indexable).toBe(false);
  });

  it("title/description/直答带真实条数与样本范围，不写大全断言", () => {
    const selection = selectCnDirect(CN_DIRECT_SNAPSHOT, NOW);
    expect(cnDirectTitle(selection)).toContain("10 款");
    expect(cnDirectDescription(selection)).toContain("30 款");
    expect(cnDirectDescription(selection)).toContain("2026-12-17");
    expect(cnDirectDirectAnswer(selection)).toContain("不推断");
    for (const text of [
      cnDirectTitle(selection),
      cnDirectDescription(selection),
      cnDirectDirectAnswer(selection),
    ]) {
      expect(text).not.toContain("大全");
      expect(text).not.toContain("最全");
    }
  });

  it("起步价带口径 basis；pending 起步价不拼价", () => {
    const kling = CN_DIRECT_SNAPSHOT.find((e) => e.key === "klingai.com")!;
    expect(startingPriceLabel(kling, NOW)).toContain("CNY 58/月");
    const bcut = CN_DIRECT_SNAPSHOT.find((e) => e.key === "bcut.bilibili.cn")!;
    expect(startingPriceLabel(bcut, NOW)).toBeNull();
  });

  it("呈现层字段 TTL 与 core 同源（快照漂移守卫）", () => {
    for (const field of [
      "pricingModel",
      "freeQuota",
      "startingPrice",
      "commercialUse",
      "chineseSupport",
    ] as const)
      expect(CN_FACT_TTL_DAYS[field], field).toBe(TOOL_FACT_TTL_DAYS[field]);
    expect(CN_PROMO_PRICE_TTL_DAYS).toBe(PROMO_PRICE_TTL_DAYS);
  });

  it("过期 promo 起步价不展示：即梦 ¥33 活动价 7 天 TTL 后降级", () => {
    const jimeng = CN_DIRECT_SNAPSHOT.find(
      (e) => e.key === "jimeng.jianying.com",
    )!;
    expect(jimeng.startingPrice?.value?.promo).toBe(true);
    // verifiedAt 2026-12-16；7 天内仍展示，恰好满 7 天即降级（边界失效）。
    expect(
      startingPriceLabel(jimeng, new Date("2026-12-22T12:00:00Z")),
    ).toContain("CNY 33/月");
    expect(
      startingPriceLabel(jimeng, new Date("2026-12-23T00:00:00Z")),
    ).toBeNull();
    expect(
      startingPriceLabel(jimeng, new Date("2026-12-27T12:00:00Z")),
    ).toBeNull();
  });

  it("非 promo 起步价按 30 天 TTL 降级", () => {
    const kling = CN_DIRECT_SNAPSHOT.find((e) => e.key === "klingai.com")!;
    expect(
      startingPriceLabel(kling, new Date("2027-01-14T12:00:00Z")),
    ).toContain("CNY 58/月");
    expect(
      startingPriceLabel(kling, new Date("2027-01-15T00:00:00Z")),
    ).toBeNull();
  });

  it("过期文本字段不展示：30 天字段与中文 90 天分档", () => {
    const jimeng = CN_DIRECT_SNAPSHOT.find(
      (e) => e.key === "jimeng.jianying.com",
    )!;
    const day31 = new Date("2027-01-16T12:00:00Z"); // verifiedAt 2026-12-16 后 31 天
    expect(verifiedText(jimeng.pricingModel, CN_FACT_TTL_DAYS.pricingModel, day31)).toBeNull();
    expect(verifiedText(jimeng.freeQuota, CN_FACT_TTL_DAYS.freeQuota, day31)).toBeNull();
    expect(
      verifiedText(jimeng.chineseSupport, CN_FACT_TTL_DAYS.chineseSupport, day31),
    ).not.toBeNull();
    const day91 = new Date("2027-03-17T12:00:00Z"); // 91 天后，中文亦过期
    expect(
      verifiedText(jimeng.chineseSupport, CN_FACT_TTL_DAYS.chineseSupport, day91),
    ).toBeNull();
  });
});

describe("cn-direct sitemap 条件收录", () => {
  it("达门槛才提交，lastModified 为最晚核验日期", () => {
    const selection = selectCnDirect(CN_DIRECT_SNAPSHOT, NOW);
    const entries = cnDirectEntries("https://58q8.com/", selection);
    expect(entries).toHaveLength(1);
    expect(entries[0].url).toBe("https://58q8.com/cn-direct");
    expect((entries[0].lastModified as Date)?.toISOString()).toBe(
      "2026-12-17T00:00:00.000Z",
    );
  });

  it("未达门槛不提交", () => {
    expect(
      cnDirectEntries("https://58q8.com", { indexable: false, newestVerifiedAt: null }),
    ).toEqual([]);
  });
});

describe("cn-direct 页面守卫", () => {
  const page = readFileSync(
    join(process.cwd(), "apps/web-overlay/src/app/cn-direct/page.tsx"),
    "utf8",
  );

  it("canonical、直答首段、ItemList 齐全，无假评分", () => {
    expect(page).toContain("alternates: { canonical: CN_DIRECT_PATH }");
    expect(page).toContain("cnDirectDirectAnswer(selection)");
    expect(page).toContain("'@type': 'ItemList'");
    expect(page).not.toContain("aggregateRating");
    expect(page).not.toContain("ratingValue");
  });

  it("未达门槛自动 noindex，与 sitemap 条件同频", () => {
    expect(page).toContain("robots: { index: false, follow: true }");
    expect(page).toContain("selection.indexable");
  });

  it("TTL 判定时刻在缓存内取并透传，缓存外不读当前时间（预渲染 unstable value 守卫）", () => {
    expect(page).toContain("nowIso");
    expect(page).toContain("<DirectCard key={entry.key} entry={entry} now={now} />");
    // 呈现层调用必须显式传 now，禁止回退到默认参数 new Date()
    expect(page).not.toMatch(/verifiedText\(entry\.\w+\)/);
    expect(page).not.toMatch(/startingPriceLabel\(entry\)/);
    expect(page).not.toMatch(/verifiedText\(entry\.\w+, CN_FACT_TTL_DAYS\.\w+\)/);
  });

  it("内链：场景/对比/目录/首页齐全", () => {
    for (const href of ['"/scenes"', '"/compare"', '"/sites"', '"/"']) {
      expect(page).toContain(`href=${href}`);
    }
  });
});

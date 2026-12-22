/**
 * 战略轮次2：工具事实层信封守卫。
 * verified 必须有来源+日期；pending 不填值；过期降级且不命中肯定筛选；
 * 等级自动计算；种子数据全量过校验（地区 pending 不冒充直连）。
 */
import { describe, expect, it } from "vitest";
import {
  CURATED_TOOL_FACTS,
  findCuratedToolFacts,
  isToolFactStale,
  matchesToolFactFilter,
  summarizeToolFacts,
  toolVerificationLevel,
  validateToolFactRecord,
  isValidToolFactDate,
  type ToolFactRecord,
} from "../src/tool-facts.ts";

const NOW = new Date("2026-12-21T12:00:00Z");

function clone(r: ToolFactRecord): ToolFactRecord {
  return JSON.parse(JSON.stringify(r)) as ToolFactRecord;
}

describe("tool-facts 信封校验", () => {
  it("种子数据全部通过校验", () => {
    for (const r of CURATED_TOOL_FACTS) expect(validateToolFactRecord(r, NOW)).toEqual([]);
    expect(CURATED_TOOL_FACTS.length).toBe(30);
  });

  it("日期校验拒绝 Date 自动归一化的无效日历日期", () => {
    expect(isValidToolFactDate("2026-12-17")).toBe(true);
    expect(isValidToolFactDate("2026-02-31")).toBe(false);
    expect(isValidToolFactDate(null)).toBe(false);
    expect(isValidToolFactDate(undefined)).toBe(false);
    const r = clone(CURATED_TOOL_FACTS[0]);
    r.freeQuota.verifiedAt = "2026-02-31";
    expect(validateToolFactRecord(r, NOW).some((e) => e.includes("真实日历日期"))).toBe(true);
    expect(isToolFactStale("freeQuota", r.freeQuota, NOW)).toBe(true);
    const missing = clone(CURATED_TOOL_FACTS[0]);
    delete missing.freeQuota.verifiedAt;
    expect(isToolFactStale("freeQuota", missing.freeQuota, NOW)).toBe(true);
  });

  it("TTL 恰好到期即降级，避免边界多保留一天", () => {
    const fact = { value: "x", status: "verified" as const, sourceUrl: "https://example.com", sourceType: "official_help" as const, verifiedAt: "2026-12-17" };
    expect(isToolFactStale("freeQuota", fact, new Date("2027-01-15T23:59:59.999Z"))).toBe(false);
    expect(isToolFactStale("freeQuota", fact, new Date("2027-01-16T00:00:00.000Z"))).toBe(true);
  });


  it("轮次19全球工具扩容：ElevenLabs/Suno/Canva 一手证据，未核字段保持 pending", () => {
    for (const key of ["elevenlabs.io", "suno.com", "canva.com"]) expect(findCuratedToolFacts(key), key).not.toBeNull();
    expect(findCuratedToolFacts("elevenlabs.io")!.chineseSupport.status).toBe("verified");
    expect(findCuratedToolFacts("elevenlabs.io")!.cnAvailability.status).toBe("pending");
    expect(findCuratedToolFacts("suno.com")!.commercialUse.value).toBe("paid_only");
    expect(findCuratedToolFacts("suno.com")!.chineseSupport.status).toBe("pending");
    expect(findCuratedToolFacts("canva.com")!.commercialUse.status).toBe("pending");
    expect(findCuratedToolFacts("canva.com")!.startingPrice.value?.basis).toContain("促销");
  });

  it("日期校验拒绝 Date 自动归一化的无效日历日期", () => {
    expect(isValidToolFactDate("2026-12-17")).toBe(true);
    expect(isValidToolFactDate("2026-02-31")).toBe(false);
    const r = clone(CURATED_TOOL_FACTS[0]);
    r.freeQuota.verifiedAt = "2026-02-31";
    expect(validateToolFactRecord(r, NOW).some((e) => e.includes("真实日历日期"))).toBe(true);
    expect(isToolFactStale("freeQuota", r.freeQuota, NOW)).toBe(true);
  });

  it("TTL 恰好到期即降级，避免边界多保留一天", () => {
    const fact = { value: "x", status: "verified" as const, sourceUrl: "https://example.com", sourceType: "official_help" as const, verifiedAt: "2026-12-17" };
    expect(isToolFactStale("freeQuota", fact, new Date("2027-01-15T23:59:59.999Z"))).toBe(false);
    expect(isToolFactStale("freeQuota", fact, new Date("2027-01-16T00:00:00.000Z"))).toBe(true);
  });

  it("轮次10扩容：key 唯一、冲突字段 pending 不填值、地区不冒充直连", () => {
    const keys = CURATED_TOOL_FACTS.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of ["pictory.ai", "invideo.io", "captions.ai", "descript.com", "pika.art", "d-id.com"])
      expect(findCuratedToolFacts(k), k).not.toBeNull();
    const cap = findCuratedToolFacts("captions.ai")!;
    expect(cap.freeQuota.status).toBe("pending"); // 官网口径冲突降级
    expect(cap.watermarkExport.status).toBe("pending");
    const did = findCuratedToolFacts("d-id.com")!;
    expect(did.startingPrice.status).toBe("pending"); // 定价页未呈现价格
    for (const r of CURATED_TOOL_FACTS)
      if (!["bcut.bilibili.cn", "aigc.baidu.com", "bigmodel.cn", "tongyi.aliyun.com", "capcut.cn", "klingai.com", "jimeng.jianying.com", "hailuoai.com", "vidu.cn", "hunyuan.tencent.com"].includes(r.key)) // 轮次30：可灵/即梦中国区官方渠道证据升 direct
        expect(r.cnAvailability.status).toBe("pending");
  });

  it("轮次11国产第二批：冲突/API口径不入表，周期未标价格 pending", () => {
    for (const k of ["vidu.com", "klingai.com", "jimeng.jianying.com", "pixverse.ai"])
      expect(findCuratedToolFacts(k), k).not.toBeNull();
    expect(findCuratedToolFacts("pixverse.ai")!.startingPrice.status).toBe("pending");
    expect(findCuratedToolFacts("pixverse.ai")!.freeQuota.status).toBe("pending");
    expect(findCuratedToolFacts("klingai.com")!.freeQuota.status).toBe("pending");
    for (const k of ["chatglm.cn"])
      expect(findCuratedToolFacts(k), k).toBeNull();
    // 轮次16：海螺国际站条款原文核验后入表，中文支持仍 pending 不推断
    expect(findCuratedToolFacts("hailuoai.video")!.chineseSupport.status).toBe("pending");
    // 轮次17：万相国际站/必剪/度加官网原文入表；轮次18国产组入表后国内直连五条有官网证据，商用未公布不推断
    for (const k of ["create.wan.video", "bcut.bilibili.cn", "aigc.baidu.com"])
      expect(findCuratedToolFacts(k), k).not.toBeNull();
    expect(findCuratedToolFacts("create.wan.video")!.commercialUse.status).toBe("pending");
    expect(findCuratedToolFacts("bcut.bilibili.cn")!.cnAvailability.value).toBe("direct");
    expect(findCuratedToolFacts("bcut.bilibili.cn")!.commercialUse.status).toBe("pending");
    expect(findCuratedToolFacts("aigc.baidu.com")!.commercialUse.value).toBe("separate_license");
    expect(findCuratedToolFacts("aigc.baidu.com")!.startingPrice.status).toBe("pending");
  });

  it("verified 缺 sourceUrl/verifiedAt 被拒", () => {
    const r = clone(CURATED_TOOL_FACTS[0]);
    delete r.pricingModel.sourceUrl;
    delete r.pricingModel.verifiedAt;
    const errors = validateToolFactRecord(r, NOW);
    expect(errors.some((e) => e.includes("sourceUrl"))).toBe(true);
    expect(errors.some((e) => e.includes("verifiedAt"))).toBe(true);
  });

  it("pending 填值被拒（未知不填值）", () => {
    const r = clone(CURATED_TOOL_FACTS[0]);
    r.cnAvailability.value = "direct";
    expect(validateToolFactRecord(r, NOW).some((e) => e.includes("cnAvailability"))).toBe(true);
  });

  it("cnAvailability verified 无证据范围 note 被拒（轮次36）", () => {
    const r = clone(findCuratedToolFacts("klingai.com")!);
    expect(r.cnAvailability.value).toBe("direct");
    delete r.cnAvailability.note;
    expect(validateToolFactRecord(r, NOW).some((e) => e.includes("证据层级"))).toBe(true);
    r.cnAvailability.note = "   ";
    expect(validateToolFactRecord(r, NOW).some((e) => e.includes("证据层级"))).toBe(true);
  });

  it("verifiedAt 在未来被拒；价格口径 basis 必填", () => {
    const r = clone(CURATED_TOOL_FACTS[0]);
    r.freeQuota.verifiedAt = "2027-01-01";
    if (r.startingPrice.value) r.startingPrice.value.basis = "";
    const errors = validateToolFactRecord(r, NOW);
    expect(errors.some((e) => e.includes("未来"))).toBe(true);
    expect(errors.some((e) => e.includes("basis"))).toBe(true);
  });
});

describe("tool-facts 过期与等级", () => {
  it("价格字段 30 天 TTL：31 天后 stale，29 天不 stale", () => {
    const fact = CURATED_TOOL_FACTS[0].startingPrice;
    expect(isToolFactStale("startingPrice", fact, new Date("2027-01-14T00:00:00Z"))).toBe(false);
    expect(isToolFactStale("startingPrice", fact, new Date("2027-01-17T00:00:00Z"))).toBe(true);
  });

  it("等级自动计算：核心五字段齐=deep，缺中文=basic，全过期=unverified", () => {
    const syn = findCuratedToolFacts("synthesia.io")!;
    expect(toolVerificationLevel(syn, NOW)).toBe("deep");
    const opus = findCuratedToolFacts("opus.pro")!;
    expect(toolVerificationLevel(opus, NOW)).toBe("basic"); // 中文 pending
    expect(toolVerificationLevel(syn, new Date("2027-06-01T00:00:00Z"))).toBe("unverified");
  });
});

describe("tool-facts 肯定筛选（未知不命中）", () => {
  it("轮次28：促销起步价 7 天 TTL，常规价仍 30 天", () => {
    const promo = CURATED_TOOL_FACTS.filter((r) => r.startingPrice.value?.promo);
    expect(promo.map((r) => r.key).sort()).toEqual(["jimeng.jianying.com", "vidu.com"]);
    for (const r of promo) {
      // 核验 2026-12-21（轮次114 官网续核）：6 天后未过期，8 天后 stale（常规价此时仍新鲜）
      expect(isToolFactStale("startingPrice", r.startingPrice, new Date("2026-12-27T00:00:00Z"))).toBe(false);
      expect(isToolFactStale("startingPrice", r.startingPrice, new Date("2026-12-29T00:00:00Z"))).toBe(true);
    }
    const regular = CURATED_TOOL_FACTS.find((r) => r.key === "opus.pro")!;
    expect(regular.startingPrice.value?.promo).toBeUndefined();
    expect(isToolFactStale("startingPrice", regular.startingPrice, new Date("2026-12-29T00:00:00Z"))).toBe(false);
  });

  it("verified 且未过期才命中；pending/stale 不命中", () => {
    const opus = findCuratedToolFacts("opus.pro")!;
    expect(matchesToolFactFilter(opus, "commercialUse", "paid_only", NOW)).toBe(true);
    expect(matchesToolFactFilter(opus, "cnAvailability", "direct", NOW)).toBe(false);
    expect(
      matchesToolFactFilter(opus, "commercialUse", "paid_only", new Date("2027-02-01T00:00:00Z")),
    ).toBe(false);
  });

  it("未入表工具返回 null，不编造", () => {
    expect(findCuratedToolFacts("not-in-directory.example")).toBeNull();
  });
});

describe("tool-facts 聚合摘要（轮次15保鲜监测）", () => {
  it("30 条分布：地区十条直连有据，核验日期如实", () => {
    const sum = summarizeToolFacts(CURATED_TOOL_FACTS, NOW);
    expect(sum.records).toBe(30);
    const cn = sum.fields.find((f) => f.field === "cnAvailability")!;
    expect(cn.pending).toBe(20);
    expect(cn.verifiedFresh).toBe(10);
    for (const f of sum.fields)
      expect(f.verifiedFresh + f.verifiedStale + f.pending + f.unavailable).toBe(30);
    expect(sum.oldestVerifiedAt).toBe("2026-12-16");
    expect(sum.newestVerifiedAt).toBe("2026-12-21");
    expect(sum.staleRecordKeys).toEqual([]);
  });

  it("过期后进入复核队列，stale 不算新鲜", () => {
    const sum = summarizeToolFacts(CURATED_TOOL_FACTS, new Date("2027-02-01T00:00:00Z"));
    const price = sum.fields.find((f) => f.field === "startingPrice")!;
    expect(price.verifiedFresh).toBe(0);
    expect(price.verifiedStale).toBeGreaterThan(0);
    expect(sum.staleRecordKeys.length).toBe(30);
  });

  it("空集不编造日期", () => {
    const sum = summarizeToolFacts([], NOW);
    expect(sum.records).toBe(0);
    expect(sum.oldestVerifiedAt).toBeNull();
    expect(sum.staleRecordKeys).toEqual([]);
  });

  it("轮次18国产组：API按次/按秒不冒充月价，免费清影不可商用", () => {
    const zhipu = findCuratedToolFacts("bigmodel.cn")!;
    expect(zhipu.startingPrice.status).toBe("pending");
    expect(zhipu.commercialUse.value).toBe("paid_only");
    expect(zhipu.cnAvailability.value).toBe("direct");
    const wan = findCuratedToolFacts("tongyi.aliyun.com")!;
    expect(wan.startingPrice.status).toBe("pending");
    expect(wan.cnAvailability.value).toBe("direct");
    const jy = findCuratedToolFacts("capcut.cn")!;
    expect(jy.commercialUse.value).toBe("separate_license");
    expect(jy.startingPrice.status).toBe("pending");
  });

  it("轮次38国内入口组：direct 带证据范围，未取原文不填充不平移", () => {
    for (const k of ["hailuoai.com", "vidu.cn", "hunyuan.tencent.com"]) {
      const r = findCuratedToolFacts(k)!;
      expect(r.cnAvailability.value, k).toBe("direct");
      expect(r.cnAvailability.note, k).toBeTruthy(); // 证据范围随值记录
      expect(r.commercialUse.status, k).toBe("pending"); // 商用未明示不推断
    }
    const hailuo = findCuratedToolFacts("hailuoai.com")!;
    expect(hailuo.freeQuota.status).toBe("pending"); // 网页额度未取得原文
    expect(hailuo.startingPrice.value?.basis).toContain("iOS 内购口径");
    const vidu = findCuratedToolFacts("vidu.cn")!;
    expect(vidu.startingPrice.status).toBe("pending"); // 不填第三方 ¥ 数字
    expect(vidu.freeQuota.status).toBe("pending");
    expect(vidu.watermarkExport.status).toBe("pending");
    const hunyuan = findCuratedToolFacts("hunyuan.tencent.com")!;
    expect(hunyuan.startingPrice.status).toBe("pending"); // API 按量不冒充月价
    expect(hunyuan.pricingModel.value).toContain("TokenHub");
  });
});

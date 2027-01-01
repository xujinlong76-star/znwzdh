/**
 * 分面回填服务（DEV_BACKLOG A3）：给缺失分面的站点补推导值。
 *
 * 接入点（都走既有通道，不另起机制）：
 * 1. seed.ts runSeed 结尾——冷启动后整库补齐，docker 首次启动即有数据；
 * 2. storage.ts writeNavigationData 的 post-commit 阶段——每次快照写回
 *    （后台导入/编辑保存）后对全库 heal，新增站点自动获得标注。
 *
 * 纪律（与 packages/core/src/pricing.ts 同源）：
 * - 只填空缺，已有值——尤其管理员手标——永不覆盖；
 * - pricing 每站必落一个值：人工核实覆盖表 > 强信号规则 > unknown 显式
 *   「未标注」，绝不猜；platform 只补无条件真值 web（本站收录标准即
 *   「可在线访问的网址」，见覆盖表文件头与 backfill 脚本同一口径）；
 * - 本服务失败不该拖垮调用方主流程：调用点各自 try/catch 只记日志。
 */
import { deriveFormFacets, deriveLanguageFacets, derivePricing, deriveSceneFacet, isLegacySceneFallback, type PricingOverrides, type PricingValue } from "@navhub/core";
import { chunkList, inPredicate } from "@navhub/store";
import pricingOverridesJson from "../../../packages/core/src/pricing-overrides.json" with { type: "json" };
import type { AppContext } from "./context.ts";
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

/**
 * 人工核实覆盖表：与 core 源码同目录的 pricing-overrides.json 直引导入，
 * esbuild 打包进单文件 main.mjs（2026-12-24 both 部署 #333 教训：原
 * require.resolve("@navhub/core") 运行时寻址在服务器单文件形态下
 * MODULE_NOT_FOUND，顶层加载直接拖垮 api 启动；且 external 静态 import
 * 同样在服务器缺包。覆盖表必须随 bundle 走，不依赖服务器文件布局）。
 * 直引即编译期存在性保证，不再有静默降级为空表的路径——缺文件构建即红，
 * 回填不会把应命中覆盖表的站写成 unknown 粘住。
 */
const PRICING_OVERRIDES = pricingOverridesJson as unknown as PricingOverrides;

export interface FacetBackfillSite {
  id: string;
  url: string;
  categoryId?: string | null;
  title?: string | null;
  description?: string | null;
  tags?: string[];
  facets?: Record<string, string[]> | undefined;
}

export interface FacetBackfillReport {
  scanned: number;
  /** 本次新写入的 pricing 行数。 */
  filledPricing: number;
  /** 本次新写入的 platform=web 行数。 */
  filledPlatform: number;
  /** 已有 pricing、本次跳过的站点数（保护人工标注）。 */
  alreadyLabeled: number;
  /** 本次新写入的 language 行数（A15 强信号推导）。 */
  filledLanguage: number;
  /** 本次新写入的 form 行数。 */
  filledForm: number;
  /** 本次新写入的 scene 行数（按一级类目映射）。 */
  filledScene: number;
  /** 本次治愈的 scene 旧兜底签名站点数（重导/清除，人工标注不算）。 */
  healedScene: number;
  /** 新写入 pricing 的值分布。 */
  byValue: Partial<Record<PricingValue, number>>;
  /** 新写入 pricing 的来源分布：override=人工核实表 / rule=强信号规则 / unknown=显式未标注。 */
  bySource: { override: number; rule: number; unknown: number };
}

type DerivedFill = { siteId: string; values: string[]; healLegacyScene?: boolean } & (
  | { facetKey: "pricing"; pricing: ReturnType<typeof derivePricing> }
  | { facetKey: "platform" | "language" | "form" | "scene" }
);

// 读侧会隐藏旧签名。只查本片，且拉全 scene 值，不能把包含第三个人工值的站误判为二元组。
async function storedScenes(repo: AppContext["repo"], sites: FacetBackfillSite[]) {
  const pred = inPredicate("site_id", sites.map((s) => s.id));
  const bySite = new Map<string, string[]>();
  try {
    const rows = await repo.raw(
      `SELECT site_id, facet_value FROM site_facets WHERE facet_key = 'scene' AND ${pred.sql}`, pred.params,
    );
    for (const row of rows) {
      const id = String(row.site_id);
      const values = bySite.get(id) ?? [];
      values.push(String(row.facet_value));
      bySite.set(id, values);
    }
    return bySite;
  } catch {
    return null; // 无法确认签名时禁止替换，仍可补缺。
  }
}

async function applyFills(repo: AppContext["repo"], fills: DerivedFill[]): Promise<number[]> {
  if (typeof repo.fillSiteFacetsBatch === "function") return repo.fillSiteFacetsBatch(fills);
  // 精简仓储仍使用原单键接口；单值接口成功返回 void，多值接口返回新增行数。
  const counts: number[] = [];
  for (const { siteId, facetKey, values, healLegacyScene } of fills) {
    if (healLegacyScene) {
      await repo.replaceSiteFacetValues(siteId, facetKey, values);
      counts.push(1);
    } else if (facetKey === "pricing" || facetKey === "platform") {
      await repo.fillSiteFacetIfAbsent(siteId, facetKey, values[0]!);
      counts.push(1);
    } else {
      counts.push(await repo.fillSiteFacetsIfAbsent(siteId, facetKey, values));
    }
  }
  return counts;
}

/**
 * 回填站点派生分面：pricing 缺失时按核实表 / 规则推导补写，platform 缺失补 web；已有标注跳过。
 * @param ctx 应用上下文
 * @param sites 待回填站点
 * @returns 扫描 / 补写 / 跳过统计与值分布
 */
export async function backfillDerivedFacets(
  ctx: AppContext,
  sites: FacetBackfillSite[],
): Promise<FacetBackfillReport> {
  const report: FacetBackfillReport = {
    scanned: sites.length,
    filledPricing: 0,
    filledPlatform: 0,
    alreadyLabeled: 0,
    filledLanguage: 0,
    filledForm: 0,
    filledScene: 0,
    healedScene: 0,
    byValue: {},
    bySource: { override: 0, rule: 0, unknown: 0 },
  };
  // scene 推导需要「类目 → 一级 slug」：整树读一次建父链索引（类目数百级，成本可忽略）
  const rootSlugByCategoryId = new Map<string, string>();
  let categoriesAvailable = true;
  try {
    const categories = await ctx.repo.listCategories();
    const byId = new Map(categories.map((c) => [c.id, c] as const));
    for (const c of categories) {
      let cur: typeof c | undefined = c;
      const seen = new Set<string>();
      while (cur?.parentId && byId.has(cur.parentId) && !seen.has(cur.id)) {
        seen.add(cur.id);
        cur = byId.get(cur.parentId);
      }
      if (cur?.slug) rootSlugByCategoryId.set(c.id, cur.slug);
    }
  } catch {
    // 类目树读不到时 scene 推导整体跳过（留空），不阻断 pricing/platform 回填
    categoriesAvailable = false;
  }
  for (const part of chunkList(sites)) {
    const scenes = categoriesAvailable ? await storedScenes(ctx.repo, part) : null;
    const fills: DerivedFill[] = [];
    for (const site of part) {
      const { id: siteId, facets = {} } = site;
      const signal = { url: site.url, title: site.title ?? undefined, tags: site.tags };
      if (facets.pricing?.length) {
        report.alreadyLabeled += 1;
      } else {
        const pricing = derivePricing({ ...signal, description: site.description ?? undefined }, PRICING_OVERRIDES);
        fills.push({ siteId, facetKey: "pricing", values: [pricing.value], pricing });
      }
      if (!facets.platform?.length) fills.push({ siteId, facetKey: "platform", values: ["web"] });
      if (!facets.language?.length) {
        const values = deriveLanguageFacets(signal);
        if (values.length) fills.push({ siteId, facetKey: "language", values });
      }
      if (!facets.form?.length) {
        const values = deriveFormFacets(signal);
        if (values.length) fills.push({ siteId, facetKey: "form", values });
      }
      const stored = scenes?.get(siteId);
      const healLegacyScene = scenes !== null && isLegacySceneFallback(stored ?? facets.scene);
      if (categoriesAvailable && (healLegacyScene || (!stored && !facets.scene?.length))) {
        const values = deriveSceneFacet(site.categoryId ? rootSlugByCategoryId.get(site.categoryId) : undefined);
        if (healLegacyScene || values.length) fills.push({ siteId, facetKey: "scene", values, healLegacyScene });
      }
    }
    if (!fills.length) continue;
    // 事务提交后才累计，防止 PG 事务重试重复记数。已有键可能比快照更新。
    const counts = await applyFills(ctx.repo, fills);
    for (const [i, fill] of fills.entries()) {
      const n = counts[i]!;
      if (fill.facetKey === "pricing") {
        if (!n) { report.alreadyLabeled += 1; continue; }
        const { value, source } = fill.pricing;
        report.filledPricing += n;
        setOwnRecordValue(report.byValue, value, ((Object.hasOwn(report.byValue, value) ? report.byValue[value] : undefined) ?? 0) + n);
        setOwnRecordValue(report.bySource, source, ((Object.hasOwn(report.bySource, source) ? report.bySource[source] : undefined) ?? 0) + n);
      } else if (fill.facetKey === "platform") report.filledPlatform += n;
      else if (fill.facetKey === "language") report.filledLanguage += n;
      else if (fill.facetKey === "form") report.filledForm += n;
      else if (fill.healLegacyScene) report.healedScene += n;
      else report.filledScene += n;
    }
  }
  return report;
}

/** 报告压成一行日志文本（seed / storage 两处调用点共用）。 */
export function formatFacetBackfillReport(report: FacetBackfillReport): string {
  return (
    `扫描 ${report.scanned} 站：补 pricing ${report.filledPricing} 条` +
    `（人工核实表 ${report.bySource.override} / 强信号规则 ${report.bySource.rule} / 未标注 ${report.bySource.unknown}），` +
    `补 platform=web ${report.filledPlatform} 条，补 language ${report.filledLanguage} 条、form ${report.filledForm} 条、scene ${report.filledScene} 条，治愈 scene 旧兜底 ${report.healedScene} 站，已有标注跳过 ${report.alreadyLabeled} 站`
  );
}

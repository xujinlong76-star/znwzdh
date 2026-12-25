/**
 * 分面回填服务（DEV_BACKLOG A3）：给缺失分面的站点补推导值。
 *
 * 接入点（都走既有通道，不另起机制）：
 * 1. seed.ts runSeed 结尾——冷启动后整库补齐，docker 首次启动即有数据；
 * 2. storage.ts writeNavigationData 的 post-commit 阶段——每次快照写回
 *    （后台导入/编辑保存）后对全库 heal，新增站点自动获得标注。
 *
 * 纪律（与 packages/core/src/pricing.ts 同源）：
 * - 只填空缺（fillSiteFacetIfAbsent），已有值——尤其管理员手标——永不覆盖；
 * - pricing 每站必落一个值：人工核实覆盖表 > 强信号规则 > unknown 显式
 *   「未标注」，绝不猜；platform 只补无条件真值 web（本站收录标准即
 *   「可在线访问的网址」，见覆盖表文件头与 backfill 脚本同一口径）；
 * - language 例外：人工核实覆盖表（language-overrides.json）命中站常驻
 *   签名治愈——存量恰为规则推导签名（如站名 CJK 误判的 [zh]）时整键
 *   替换为定版值；与定版一致或非签名的人工组合一律不动（管理员把
 *   覆盖表站手标回恰 [zh] 会在下次回填被回滚为定版值，定版优先）；
 * - 本服务失败不该拖垮调用方主流程：调用点各自 try/catch 只记日志。
 */
import { deriveFormFacets, deriveLanguageFacets, derivePricing, deriveSceneFacet, isLegacySceneFallback, lookupLanguageOverride, type LanguageOverrides, type PricingOverrides, type PricingValue } from "@navhub/core";
import pricingOverridesJson from "../../../packages/core/src/pricing-overrides.json" with { type: "json" };
import languageOverridesJson from "../../../packages/core/src/language-overrides.json" with { type: "json" };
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

/**
 * 人工核实语言覆盖表：同 pricing 直引注入随 bundle 走，缺文件构建即红，
 * 不静默降级空表（空表会让误判 zh 的存量签名永远治不掉）。
 */
const LANGUAGE_OVERRIDES = languageOverridesJson as unknown as LanguageOverrides;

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
  /** 本次治愈的 language 覆盖表签名站点数（存量恰为规则误判签名，人工组合不算）。 */
  healedLanguage: number;
  /** 新写入 pricing 的值分布。 */
  byValue: Partial<Record<PricingValue, number>>;
  /** 新写入 pricing 的来源分布：override=人工核实表 / rule=强信号规则 / unknown=显式未标注。 */
  bySource: { override: number; rule: number; unknown: number };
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
    healedLanguage: 0,
    byValue: {},
    bySource: { override: 0, rule: 0, unknown: 0 },
  };
  // scene 推导需要「类目 → 一级 slug」：整树读一次建父链索引（类目数百级，成本可忽略）
  const rootSlugByCategoryId = new Map<string, string>();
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
  }
  // scene 旧兜底签名存量：一条查询批量识别（读侧已藏签名，不能靠 facets 判断落库行）
  const legacySceneSiteIds = new Set<string>();
  try {
    const rows = await ctx.repo.raw(
      "SELECT site_id, facet_value FROM site_facets WHERE facet_key = 'scene' AND facet_value IN ('dev', 'efficiency')",
    );
    const bySite = new Map<string, string[]>();
    for (const r of rows) {
      const id = String(r.site_id);
      bySite.set(id, [...(bySite.get(id) ?? []), String(r.facet_value)]);
    }
    // 签名须恰为二元组：还须确认该站 scene 无其它值（上面只查了两值）
    for (const [id, vals] of bySite) {
      if (!isLegacySceneFallback(vals)) continue;
      const stored = await ctx.repo.getSiteFacets(id);
      if (isLegacySceneFallback(stored.scene)) legacySceneSiteIds.add(id);
    }
  } catch {
    // 查询失败时治愈整体跳过，不阻断其余回填
  }
  for (const site of sites) {
    const facets = site.facets ?? {};
    if ((facets.pricing?.length ?? 0) > 0) {
      report.alreadyLabeled += 1;
    } else {
      const derived = derivePricing(
        {
          url: site.url,
          title: site.title ?? undefined,
          description: site.description ?? undefined,
          tags: site.tags,
        },
        PRICING_OVERRIDES,
      );
      await ctx.repo.fillSiteFacetIfAbsent(site.id, "pricing", derived.value);
      report.filledPricing += 1;
      setOwnRecordValue(report.byValue, derived.value, ((Object.hasOwn(report.byValue, derived.value) ? report.byValue[derived.value] : undefined) ?? 0) + 1);
      setOwnRecordValue(report.bySource, derived.source, ((Object.hasOwn(report.bySource, derived.source) ? report.bySource[derived.source] : undefined) ?? 0) + 1);
    }
    if ((facets.platform?.length ?? 0) === 0) {
      await ctx.repo.fillSiteFacetIfAbsent(site.id, "platform", "web");
      report.filledPlatform += 1;
    }
    // A15：language / form / scene 强信号推导（只填空缺，推导不出留空走未标注桶）
    const signal = { url: site.url, title: site.title ?? undefined, tags: site.tags };
    // language 覆盖表常驻签名治愈：覆盖表=人工定版。存量为空按定版填；
    // 存量恰为不带覆盖表的规则推导签名（如 A 档 5 站误判 [zh]）=污染行，
    // 整键替换为定版值；其余存量（与定版一致、或非签名人工组合如
    // [zh,multilingual]）一律不动——已知残余靠覆盖表 evidence 复核，
    // 不代码强压。规则信号漂移致签名不再相等时同样不治愈、单独登记。
    const languageOverride = lookupLanguageOverride(site.url, LANGUAGE_OVERRIDES);
    const storedLanguage = facets.language ?? [];
    if (languageOverride) {
      const sameSet = (a: string[], b: readonly string[]) =>
        a.length === b.length && a.every((v) => b.includes(v));
      if (storedLanguage.length === 0) {
        report.filledLanguage += await ctx.repo.fillSiteFacetsIfAbsent(site.id, "language", [...languageOverride.language]);
      } else if (!sameSet(storedLanguage, languageOverride.language) && sameSet(storedLanguage, deriveLanguageFacets(signal))) {
        await ctx.repo.replaceSiteFacetValues(site.id, "language", [...languageOverride.language]);
        report.healedLanguage += 1;
      }
    } else if (storedLanguage.length === 0) {
      report.filledLanguage += await ctx.repo.fillSiteFacetsIfAbsent(site.id, "language", deriveLanguageFacets(signal, LANGUAGE_OVERRIDES));
    }
    if ((facets.form?.length ?? 0) === 0) {
      report.filledForm += await ctx.repo.fillSiteFacetsIfAbsent(site.id, "form", deriveFormFacets(signal));
    }
    const rootSlug = site.categoryId ? rootSlugByCategoryId.get(site.categoryId) : undefined;
    if (legacySceneSiteIds.has(site.id) || isLegacySceneFallback(facets.scene)) {
      // 存量治愈：旧兜底 [dev,efficiency] 不是人工标注（策划表无此二元组），
      // 按一级类目重导；无对应场景清掉留空，不硬凑。非签名值永不覆盖。
      await ctx.repo.replaceSiteFacetValues(site.id, "scene", deriveSceneFacet(rootSlug));
      report.healedScene += 1;
    } else if ((facets.scene?.length ?? 0) === 0) {
      report.filledScene += await ctx.repo.fillSiteFacetsIfAbsent(site.id, "scene", deriveSceneFacet(rootSlug));
    }
  }
  return report;
}

/** 报告压成一行日志文本（seed / storage 两处调用点共用）。 */
export function formatFacetBackfillReport(report: FacetBackfillReport): string {
  return (
    `扫描 ${report.scanned} 站：补 pricing ${report.filledPricing} 条` +
    `（人工核实表 ${report.bySource.override} / 强信号规则 ${report.bySource.rule} / 未标注 ${report.bySource.unknown}），` +
    `补 platform=web ${report.filledPlatform} 条，补 language ${report.filledLanguage} 条、form ${report.filledForm} 条、scene ${report.filledScene} 条，治愈 scene 旧兜底 ${report.healedScene} 站、language 覆盖表签名 ${report.healedLanguage} 站，已有标注跳过 ${report.alreadyLabeled} 站`
  );
}

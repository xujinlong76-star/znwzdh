/**
 * 插件市场种子数据入口（纯聚合器，不含内容）。
 *
 * 2026-10-20 内容升级批次后，全部插件定义都拆到了 `apps/api/src/seed-data/**`：
 *   site-packs/    已删除（2026-11-15 卸载 34 个网址包；种子不再含网址包）。
 *   search-packs   5 个搜索引擎包（!前缀全局唯一，可同时安装）
 *   themes         14 套完整主题（20 项色板变量 + 圆角）
 *   presets        8 个工作台预设
 *   bundles        已删除（2026-12-11 整删 #43；退役处置见 seed-retirements.ts）
 *
 * 本文件只做聚合，不再承载内容——避免「改一条插件要读上千行」，也避免并发编辑冲突。
 *
 * 约束与仓库纪律一致：
 *   - 全部为声明式 JSON（零可执行代码），入库前经 validateAndCleanPluginManifest 校验；
 *   - 幂等：固定 slug 作为去重键，重复执行不会产生副本；
 *   - 预设里的模块 type 全部取自前端 WIDGET_REGISTRY 已验证集，跨度在注册表 min/max 内；
 *   - 数据质量由 apps/api/test/seed-plugins.test.ts 守门。
 */
import type { PluginStatus } from "@navhub/core";
import { allSeedPluginDefs } from "./seed-data/index.ts";

export interface SeedPluginDef {
  /** 固定 slug：既是详情页链接，也是幂等去重键 */
  slug: string;
  status: PluginStatus;
  /** 未校验的声明式清单，由 seed.ts 统一走 validateAndCleanPluginManifest */
  manifest: unknown;
  /** 精选（R2A-2）：true = 进市场精选区；rank 越小越靠前。缺省 = 不精选 */
  featured?: boolean;
  featuredRank?: number;
}

/** 全部种子插件（排序见 seed-data/index.ts：搜索包 → 主题 → 预设）。 */
export function seedPluginDefs(): SeedPluginDef[] {
  return allSeedPluginDefs;
}

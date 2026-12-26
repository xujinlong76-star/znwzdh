// 生成 apps/web-overlay/src/lib/cn-direct-snapshot.ts：
// 把 @navhub/core 的 CURATED_TOOL_FACTS 中「国内可用性承接页」需要的字段
// 快照一份到 overlay 内（key/name + cnAvailability 全信封 + direct 条目的
// pricingModel/freeQuota/startingPrice/commercialUse/chineseSupport 信封）。
//
// 为什么快照而不是直接 import @navhub/core：
// web 生产镜像只含 overlay、不含 packages/core（Dockerfile.web 只拷
// packages/core/package.json，其 exports 指向的 ./src/index.ts 在镜像里
// 不存在）。运行时 import @navhub/core 会让 docker build 在 Turbopack
// 阶段报 "Module not found: Can't resolve '@navhub/core'"（2026-11-30
// 实测）。快照是本仓既有口径（category-registry-snapshot 同款）。
//
// 用法：node scripts/generate-cn-direct-snapshot.mjs
// 漂移守卫：apps/web-overlay/test/cn-direct.test.ts 逐项核对快照与
// @navhub/core 一致（测试期可解析 core，见 vitest.config.ts）。
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");

const ROOT = join(fileURLToPath(new URL("..", import.meta.url)));
const OUT = join(ROOT, "apps", "web-overlay", "src", "lib", "cn-direct-snapshot.ts");

const FACT_FIELDS = [
  "pricingModel",
  "freeQuota",
  "startingPrice",
  "commercialUse",
  "chineseSupport",
];

function factOf(fact) {
  if (!fact) return null;
  return {
    value: fact.value ?? null,
    status: fact.status,
    sourceUrl: fact.sourceUrl ?? null,
    sourceType: fact.sourceType ?? null,
    verifiedAt: fact.verifiedAt ?? null,
    note: fact.note ?? null,
  };
}

const dir = mkdtempSync(join(ROOT, "cn-direct-snap-tmp-"));
const bundle = join(dir, "tool-facts.mjs");
try {
  const result = await build({
    entryPoints: [join(ROOT, "packages", "core", "src", "tool-facts.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    logLevel: "warning",
  });
  writeFileSync(bundle, result.outputFiles[0].text, "utf8");
  const core = await import(pathToFileURL(bundle).href);
  const entries = core.CURATED_TOOL_FACTS.map((r) => {
    const entry = {
      key: r.key,
      name: r.name,
      cnAvailability: factOf(r.cnAvailability),
    };
    // 只有 cnAvailability=direct 的条目才带其余核验字段进承接页快照；
    // pending 条目只保留可用性信封，避免页面误把未核验地区结论拼进卡片。
    if (r.cnAvailability?.value === "direct" && r.cnAvailability?.status === "verified") {
      for (const field of FACT_FIELDS) entry[field] = factOf(r[field]);
    }
    return entry;
  });
  if (entries.length === 0) throw new Error("tool-facts 为空，拒绝生成");
  const ttl = core.TOOL_FACT_TTL_DAYS?.cnAvailability;
  if (!Number.isInteger(ttl) || ttl <= 0) throw new Error("cnAvailability TTL 非法，拒绝生成");
  // 呈现层字段 TTL 与 core 同源导出：页面展示价格/额度/商用/中文前须按
  // 各字段 TTL 判 stale（promo 起步价 7 天），不能只守 cnAvailability。
  const fieldTtl = {};
  for (const field of FACT_FIELDS) {
    const days = core.TOOL_FACT_TTL_DAYS?.[field];
    if (!Number.isInteger(days) || days <= 0)
      throw new Error(`${field} TTL 非法，拒绝生成`);
    fieldTtl[field] = days;
  }
  const promoTtl = core.PROMO_PRICE_TTL_DAYS;
  if (!Number.isInteger(promoTtl) || promoTtl <= 0)
    throw new Error("PROMO_PRICE_TTL_DAYS 非法，拒绝生成");
  const json = JSON.stringify(entries, null, 2);
  const text = `/**
 * 国内可用性承接页数据快照（生成文件，勿手改）。
 *
 * 生成：node scripts/generate-cn-direct-snapshot.mjs
 * 来源：@navhub/core 的 CURATED_TOOL_FACTS（tool-facts 事实层）。
 * 只含承接页需要的字段：全部条目的 cnAvailability 信封，及 direct
 * 条目的价格/免费额度/起步价/商用/中文信封。
 *
 * 为什么快照而不是直接 import @navhub/core：web 生产镜像只含 overlay、
 * 不含 packages/core（Dockerfile.web 只拷 packages/core/package.json，
 * 其 exports 指向的 ./src/index.ts 在镜像里不存在）。运行时 import
 * @navhub/core 会让 docker build 在 Turbopack 阶段报
 * "Module not found: Can't resolve '@navhub/core'"（2026-11-30 实测）。
 * 漂移守卫：test/cn-direct.test.ts 逐项核对快照与 core 一致。
 */
export interface CnFactEnvelope<T> {
  value: T | null
  status: 'verified' | 'pending' | 'unavailable'
  sourceUrl: string | null
  sourceType: string | null
  verifiedAt: string | null
  note: string | null
}

export interface CnDirectStartingPrice {
  amountMinor: number
  currency: string
  period: 'month' | 'year' | 'one_time'
  basis: string
  promo?: boolean
}

export interface CnDirectSnapshotEntry {
  key: string
  name: string
  cnAvailability: CnFactEnvelope<string>
  pricingModel?: CnFactEnvelope<string>
  freeQuota?: CnFactEnvelope<string>
  startingPrice?: CnFactEnvelope<CnDirectStartingPrice>
  commercialUse?: CnFactEnvelope<string>
  chineseSupport?: CnFactEnvelope<string>
}

/** cnAvailability 新鲜度 TTL（天），与 core TOOL_FACT_TTL_DAYS 同源生成。 */
export const CN_AVAILABILITY_TTL_DAYS = ${ttl}

/** 呈现层字段新鲜度 TTL（天），与 core TOOL_FACT_TTL_DAYS 同源生成。 */
export const CN_FACT_TTL_DAYS = ${JSON.stringify(fieldTtl)} as const

/** 促销起步价 TTL（天），与 core PROMO_PRICE_TTL_DAYS 同源生成。 */
export const CN_PROMO_PRICE_TTL_DAYS = ${promoTtl}

export const CN_DIRECT_SNAPSHOT: readonly CnDirectSnapshotEntry[] = ${json}
`;
  writeFileSync(OUT, text, "utf8");
  const direct = entries.filter((e) => e.cnAvailability.value === "direct").length;
  console.log(`[cn-direct-snapshot] wrote ${entries.length} entries (${direct} direct) -> ${OUT}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

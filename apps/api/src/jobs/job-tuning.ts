/**
 * 任务退避/分片/去重探针纯助手：自 jobs.ts 提取，行为逐字不变；
 * 原文件 re-export 保调用面（file-line-ratchet 存量拆分 2026-12-26）。
 */
import { canonicalizeUrl, siteDedupeKey } from "@navhub/core";

/** 指数退避基数：第 n 次失败后延迟 base * 2^(n-1)（1min, 2min, 4min…） */
const BACKOFF_BASE_MS = 60_000;
/** 退避上限：防止极端场景下任务被推迟到"永远等不到" */
const BACKOFF_CAP_MS = 60 * 60_000;

/**
 * 计算第 attempt 次失败后的退避延迟：基数 60 秒指数增长，封顶 1 小时。
 * @param attempt 已失败次数（第 1 次起）
 * @returns 退避毫秒数
 */
export function backoffMs(attempt: number): number {
  const exp = Math.pow(2, Math.max(0, attempt - 1));
  return Math.min(BACKOFF_BASE_MS * exp, BACKOFF_CAP_MS);
}

/**
 * 恢复任务的分片大小。
 *
 * 默认 **1000**（原 2000）。依据 `scripts/bench-restore-chunk.ts` 实测
 * （`sites(url)` 索引已修、`getSite` 已改走主键之后）：
 *
 * | 片大小 | 10k（3 次中位） | 30k（3 次中位） |
 * |---:|---:|---:|
 * | 1000 | 2.16s | **8.86s** |
 * | 2000 | **1.78s** | 10.44s |
 * | 5000 | 2.07s | — |
 *
 * 两个量级差异都在 ±20% 内，没有压倒性的赢家。选 1000 的理由是**单次阻塞更短**
 * （30k：1.9s vs 3.0s，直接影响进度条与取消的响应）与更大库上的表现更好，
 * 不是吞吐。别用单次跑分去推翻它——这台机器单次测量能差 2 倍。
 *
 * 可用 `NAVHUB_RESTORE_CHUNK` 覆盖——这个开关主要为基准测试保留，生产不要设它。
 * 小于 100 视为误配并回落默认值：片太小会让「每片一个事务」的收益消失。
 */
/**
 * 恢复后「增量重建索引」的条数上限。超过就退回全量重建。
 *
 * 默认 5000。这个数字是「payload 大小」与「省下的工作量」的折中：
 *    · 5000 个 UUID ≈ 185KB 塞进 `jobs.payload`，尚可接受；
 *    · 而 5000 / 50001 时增量只比全量省不到 10%，多一层分支不值当。
 * 可用 `NAVHUB_REINDEX_INCREMENTAL_MAX` 覆盖（基准测试与极端场景用）。
 */
export function reindexIncrementalMax(): number {
  const raw = Number(process.env.NAVHUB_REINDEX_INCREMENTAL_MAX ?? 5000);
  if (!Number.isFinite(raw) || raw < 0) return 5000;
  return Math.floor(raw);
}

/**
 * 恢复任务的分片大小：默认 1000，可用 NAVHUB_RESTORE_CHUNK 覆盖；小于 100 视为误配回落默认值。
 * @returns 分片条数
 */
export function restoreChunkSize(): number {
  const raw = Number(process.env.NAVHUB_RESTORE_CHUNK ?? 1000);
  if (!Number.isFinite(raw) || raw < 100) return 1000;
  return Math.floor(raw);
}

/**
 * 判断候选 URL 是否已在库里（配合 `repo.findExistingSiteUrls` 用）。
 *
 * 口径必须与那支函数的探针集合一致：它除了原文和 canonical 形态，还会探
 * `canonical ± "/"`，并且返回的集合里同时装着库中原始写法与 canonical 写法。
 * 所以三种键都要试——少试一种就会把重复站点当新站插进去，而这正是要防的。
 */
export function stagedUrlExists(found: ReadonlySet<string>, url: string): boolean {
  if (!url) return true; // 空 URL 属于「不该写入」，按已存在处理最安全
  // 去重键命中（2026-12-02 去重 v4）：findExistingSiteUrls 以 `dedupe:<key>` 返回键命中
  const key = siteDedupeKey(url);
  if (key && found.has(`dedupe:${key}`)) return true;
  const canonical = canonicalizeUrl(url);
  if (found.has(url) || found.has(canonical)) return true;
  const alternate = canonical.endsWith("/") ? canonical.slice(0, -1) : canonical + "/";
  return found.has(alternate);
}


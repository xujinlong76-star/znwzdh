import { ctrPriorScore, normalizeCtrQuery } from "@navhub/core";
import type { Repository } from "../repository.ts";

/**
 * query→site CTR 先验聚合（P1-1 1e 聚合层）。
 *
 * 数据面：events 里的 click / impression / search 三类事件（都带 query；
 * click/impression 带 site_id）。此前这些信号只喂 LinUCB 通道权重，
 * query→site 层面的先验不存在，impression 也没有曝光分母可算。
 *
 * 聚合口径（recon-p11.md 1e 定版）：
 *  - 增量：水位线按 events.id 推进（出箱补报的事件 id 序与发生时刻序
 *    不一致，按 id 推进保证每行恰好处理一次；发生时刻只用于 30 天窗口过滤）；
 *  - 衰减：计数按 14 天半衰期随时间衰减（窗口截断的等价平滑版——
 *    旧点击的先验贡献连续回落，而不是在第 30 天断崖消失）；
 *  - 窗口：created_at 早于 30 天的事件不进入先验（补报的陈年点击不复活旧排名）；
 *  - 隐私：只存归一化查询词与聚合计数，不存 identity（原始事件的
 *    注销删除走 events 域，聚合行无法映射回单个用户）；
 *  - 评分：贝叶斯平滑 clicks/(分母+20)，分母优先曝光、回落搜索次数，
 *    clicks<3 时 score=NULL（无先验），纯函数在 @navhub/core/ctr-prior。
 *
 * 融合接入（fuse 的 ctr 通道）不在本层：排 P11-B 合入后另线，
 * 本层只保证聚合表与分数口径先行落地、可独立验收。
 */

/** 半衰期：14 天（与 trendScore 的 7 天点击窗口同量级、稍长——先验要比热度稳） */
export const CTR_HALF_LIFE_MS = 14 * 86_400_000;

/** 事件窗口：早于 30 天的事件不进入先验 */
export const CTR_WINDOW_MS = 30 * 86_400_000;

/** 单轮最多扫描的事件行数（积压时逐轮追赶，不一次扫爆） */
const CTR_SCAN_LIMIT = 50_000;

/** 衰减到此量级以下且 30 天未更新的行视为死行，聚合时清理 */
const CTR_PRUNE_EPSILON = 0.05;

const CTR_STATE_KEY = "search_ctr_aggregate_state";

interface CtrAggregateState {
  lastEventId: number;
  lastRunAt: number;
}

export interface QuerySiteCtrRow {
  queryNorm: string;
  siteId: string;
  clicks: number;
  impressions: number;
  searches: number;
  score: number | null;
  updatedAt: number;
}

export interface CtrAggregateResult {
  /** 本轮扫描的事件行数（水位推进量） */
  processed: number;
  /** 本轮写入/更新的聚合行数 */
  rowsTouched: number;
  /** 推进后的水位线（events.id） */
  watermark: number;
}

function rowToCtr(r: Record<string, unknown>): QuerySiteCtrRow {
  return {
    queryNorm: String(r.query_norm),
    siteId: String(r.site_id),
    clicks: Number(r.clicks ?? 0),
    impressions: Number(r.impressions ?? 0),
    searches: Number(r.searches ?? 0),
    score: r.score == null ? null : Number(r.score),
    updatedAt: Number(r.updated_at ?? 0),
  };
}

/** 读一条聚合行（query 入参会再归一化一次，与聚合键同口径） */
export async function getQuerySiteCtr(
  repo: Repository,
  query: string,
  siteId: string,
): Promise<QuerySiteCtrRow | null> {
  const queryNorm = normalizeCtrQuery(query);
  if (!queryNorm) return null;
  const rows = await repo.raw(
    "SELECT query_norm, site_id, clicks, impressions, searches, score, updated_at FROM query_site_ctr WHERE query_norm = ? AND site_id = ? LIMIT 1",
    [queryNorm, siteId],
  );
  return rows[0] ? rowToCtr(rows[0]) : null;
}

/** 读某 query 的全部聚合行（融合接入线按此取先验；本线只备读面） */
export async function listQuerySiteCtr(
  repo: Repository,
  query: string,
): Promise<QuerySiteCtrRow[]> {
  const queryNorm = normalizeCtrQuery(query);
  if (!queryNorm) return [];
  const rows = await repo.raw(
    "SELECT query_norm, site_id, clicks, impressions, searches, score, updated_at FROM query_site_ctr WHERE query_norm = ?",
    [queryNorm],
  );
  return rows.map(rowToCtr);
}

async function upsertCtrRow(repo: Repository, row: QuerySiteCtrRow): Promise<void> {
  const params = [row.queryNorm, row.siteId, row.clicks, row.impressions, row.searches, row.score, row.updatedAt];
  if (repo.db.dialect === "pg") {
    await repo.run(
      "INSERT INTO query_site_ctr (query_norm, site_id, clicks, impressions, searches, score, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT (query_norm, site_id) DO UPDATE SET clicks = EXCLUDED.clicks, impressions = EXCLUDED.impressions, searches = EXCLUDED.searches, score = EXCLUDED.score, updated_at = EXCLUDED.updated_at",
      params,
    );
  } else {
    await repo.run(
      "INSERT INTO query_site_ctr (query_norm, site_id, clicks, impressions, searches, score, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(query_norm, site_id) DO UPDATE SET clicks = excluded.clicks, impressions = excluded.impressions, searches = excluded.searches, score = excluded.score, updated_at = excluded.updated_at",
      params,
    );
  }
}

/**
 * 增量聚合一轮：衰减存量 → 扫描水位线后的新事件 → 合并计数 → 重算分数 → 清理死行。
 * now 可注入（测试用合成时钟验证衰减与窗口，不依赖真实等待）。
 */
export async function aggregateSearchCtr(
  repo: Repository,
  now: number = Date.now(),
): Promise<CtrAggregateResult> {
  const state = (await repo.getSystemState<CtrAggregateState>(CTR_STATE_KEY)) ?? {
    lastEventId: 0,
    lastRunAt: now,
  };

  // 1) 存量衰减：计数按半衰期整体回落；updated_at 不动（死行清理靠它判龄）
  const elapsed = Math.max(0, now - state.lastRunAt);
  const factor = Math.pow(0.5, elapsed / CTR_HALF_LIFE_MS);
  if (factor < 1) {
    await repo.run(
      "UPDATE query_site_ctr SET clicks = clicks * ?, impressions = impressions * ?, searches = searches * ?",
      [factor, factor, factor],
    );
  }

  // 2) 扫描水位线后的新事件（按 id 推进；窗口过滤在 JS 侧按 created_at 做，
  //    被过滤的旧事件同样推进水位——它们永远不会再变新）
  const scanned = await repo.raw(
    "SELECT id, kind, site_id, query, created_at FROM events " +
      "WHERE id > ? AND kind IN ('click', 'impression', 'search') ORDER BY id ASC LIMIT ?",
    [state.lastEventId, CTR_SCAN_LIMIT],
  );
  const watermark = scanned.length > 0 ? Number(scanned[scanned.length - 1]!.id) : state.lastEventId;
  const windowStart = now - CTR_WINDOW_MS;

  const searchDelta = new Map<string, number>();
  const siteDelta = new Map<string, { clicks: number; impressions: number }>();
  const touchedQueries = new Set<string>();
  for (const e of scanned) {
    if (Number(e.created_at ?? 0) < windowStart) continue;
    const queryNorm = normalizeCtrQuery(e.query == null ? null : String(e.query));
    if (!queryNorm) continue;
    const kind = String(e.kind);
    if (kind === "search") {
      searchDelta.set(queryNorm, (searchDelta.get(queryNorm) ?? 0) + 1);
      touchedQueries.add(queryNorm);
      continue;
    }
    const siteId = e.site_id == null ? "" : String(e.site_id);
    if (!siteId) continue;
    const key = queryNorm + "\n" + siteId;
    const delta = siteDelta.get(key) ?? { clicks: 0, impressions: 0 };
    if (kind === "click") delta.clicks += 1;
    else delta.impressions += 1;
    siteDelta.set(key, delta);
    touchedQueries.add(queryNorm);
  }

  // 3) 合并计数并重算分数：衰减可能让未被新事件触及的行跌破门槛，
  //    故分数按全表重算（聚合表量级 = query×site 对，小时级全量可接受）
  const existing = (await repo.raw(
    "SELECT query_norm, site_id, clicks, impressions, searches, score, updated_at FROM query_site_ctr",
  )).map(rowToCtr);
  const byKey = new Map(existing.map((r) => [r.queryNorm + "\n" + r.siteId, r]));
  // 每 query 的存量 searches（同 query 各行恒等，取最大值兜底历史不一致）
  const querySearches = new Map<string, number>();
  for (const r of existing) {
    querySearches.set(r.queryNorm, Math.max(querySearches.get(r.queryNorm) ?? 0, r.searches));
  }
  for (const [q, delta] of searchDelta) {
    querySearches.set(q, (querySearches.get(q) ?? 0) + delta);
  }
  for (const [key, delta] of siteDelta) {
    const [queryNorm, siteId] = key.split("\n") as [string, string];
    const row = byKey.get(key) ?? {
      queryNorm,
      siteId,
      clicks: 0,
      impressions: 0,
      searches: 0,
      score: null,
      updatedAt: now,
    };
    row.clicks += delta.clicks;
    row.impressions += delta.impressions;
    byKey.set(key, row);
  }

  let rowsTouched = 0;
  for (const row of byKey.values()) {
    const searches = querySearches.get(row.queryNorm) ?? row.searches;
    const score = ctrPriorScore({ clicks: row.clicks, impressions: row.impressions, searches });
    const touched = touchedQueries.has(row.queryNorm);
    const changed = touched || searches !== row.searches || score !== row.score;
    if (!changed) continue;
    row.searches = searches;
    row.score = score;
    row.updatedAt = now;
    await upsertCtrRow(repo, row);
    rowsTouched += 1;
  }

  // 4) 死行清理：计数衰减殆尽且 30 天未更新的行不再占表
  await repo.run(
    "DELETE FROM query_site_ctr WHERE clicks < ? AND impressions < ? AND searches < ? AND updated_at < ?",
    [CTR_PRUNE_EPSILON, CTR_PRUNE_EPSILON, CTR_PRUNE_EPSILON, now - CTR_WINDOW_MS],
  );

  await repo.setSystemState(CTR_STATE_KEY, { lastEventId: watermark, lastRunAt: now });
  return { processed: scanned.length, rowsTouched, watermark };
}

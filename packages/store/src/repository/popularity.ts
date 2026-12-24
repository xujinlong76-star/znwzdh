/**
 * 知名度回填（方案 A，2026-12-01）。
 *
 * 版本化数据文件（apps/api/src/popularity-data.json，由
 * scripts/build-popularity-data.mjs 从分数 CSV 生成）是知名度的事实源；
 * 本模块把分数写进 sites.popularity_* 三列，供 S2/S5/S6 排序键消费。
 *
 * 契约：
 *   - 匹配：site id 优先，规范化 URL（canonicalizeUrl）次之，宽松键
 *     （siteDedupeKey：剥 www、scheme 不敏感）兜底——2026-12-16 实测
 *     navigation.json 49 站无分中 5 站（微博/Midjourney/PromptBase/36氪/
 *     XMind）与条目仅 www/scheme 形态差；宽松键同键多站歧义时跳过不猜，
 *     条目计入 unmatched；
 *   - 只更新 popularity_score / popularity_source / popularity_pin 三列，
 *     不动 title/url/category/sort 等任何其他字段；
 *   - 幂等可重放：值已一致的行不写（changed 只数真变化的行），重放 changed=0；
 *   - 未匹配的库内站保持 0/空源（未评估），数据文件里多出的条目计入 unmatched 报告；
 *   - 写前捕获受影响行的旧三列值作为回滚快照（rollback），
 *     restorePopularityScores 可按快照原样恢复；
 *   - 走仓储写方法（repo.run + 事务），sites 的 UPDATE 触发器会递增
 *     data_version，快照缓存随之失效——不裸 SQL、不手工改版本号。
 */
import type { Repository } from "../repository.ts";
import { canonicalizeUrl, siteDedupeKey } from "@navhub/core";

export interface PopularityEntry {
  id: string;
  url: string;
  /** 0–100；0 且 source 为空 = 无公开证据/未评估 */
  score: number;
  tier?: string;
  source: string;
  pin?: boolean;
}

export interface PopularityRollbackRow {
  id: string;
  score: number;
  source: string | null;
  pin: boolean;
}

export interface PopularityApplyResult {
  matchedById: number;
  matchedByUrl: number;
  /** 宽松键（siteDedupeKey）兜底命中数；歧义跳过不计 */
  matchedByLoose: number;
  /** 真正写了的行数（值已一致的行不计） */
  changed: number;
  /** 数据文件里没匹配上任何库内站的条目 id */
  unmatchedEntryIds: string[];
  /** 写前旧值快照（仅含将被改动的行）；restorePopularityScores 的输入 */
  rollback: PopularityRollbackRow[];
}

interface CurrentRow {
  id: string;
  url: string;
  score: number;
  source: string | null;
  pin: boolean;
}

// 归一化热度条目：分数裁到 0–100，空 source 记 null
function normalizeEntry(e: PopularityEntry): { score: number; source: string | null; pin: boolean } {
  const score = Number.isFinite(e.score) ? Math.min(100, Math.max(0, e.score)) : 0;
  const source = typeof e.source === "string" && e.source !== "" ? e.source : null;
  return { score, source, pin: e.pin === true };
}

/** 批量写回站点热度分：按 id、规范化 URL、宽松键三级匹配；只写变化行；返回改动结果。 */
export async function applyPopularityScores(
  repo: Repository,
  entries: PopularityEntry[],
): Promise<PopularityApplyResult> {
  const rows = (await repo.raw(
    "SELECT id, url, popularity_score, popularity_source, popularity_pin FROM sites WHERE deleted_at IS NULL",
  )) as Array<Record<string, unknown>>;
  const byId = new Map<string, CurrentRow>();
  const byCanonicalUrl = new Map<string, CurrentRow>();
  const byLooseKey = new Map<string, CurrentRow[]>();
  for (const r of rows) {
    const cur: CurrentRow = {
      id: String(r.id),
      url: String(r.url),
      score: Number(r.popularity_score ?? 0),
      source: r.popularity_source == null ? null : String(r.popularity_source),
      pin: Boolean(r.popularity_pin),
    };
    byId.set(cur.id, cur);
    const key = canonicalizeUrl(cur.url);
    if (key && !byCanonicalUrl.has(key)) byCanonicalUrl.set(key, cur);
    const loose = siteDedupeKey(cur.url);
    if (loose) {
      const group = byLooseKey.get(loose) ?? [];
      group.push(cur);
      byLooseKey.set(loose, group);
    }
  }

  const result: PopularityApplyResult = {
    matchedById: 0,
    matchedByUrl: 0,
    matchedByLoose: 0,
    changed: 0,
    unmatchedEntryIds: [],
    rollback: [],
  };
  const updates: Array<{ cur: CurrentRow; next: { score: number; source: string | null; pin: boolean } }> = [];
  const claimed = new Set<string>();
  for (const entry of entries) {
    let cur = byId.get(entry.id);
    let via: "id" | "url" | "loose" = "id";
    if (!cur || claimed.has(cur.id)) {
      const key = canonicalizeUrl(entry.url ?? "");
      const byUrl = key ? byCanonicalUrl.get(key) : undefined;
      if (byUrl && !claimed.has(byUrl.id)) {
        cur = byUrl;
        via = "url";
      } else {
        // 宽松键兜底：剥 www、scheme 不敏感；未认领候选恰为 1 才命中，
        // 同键多站歧义跳过不猜（条目计入 unmatched 报告）。
        const loose = siteDedupeKey(entry.url ?? "");
        const candidates = (loose ? byLooseKey.get(loose) ?? [] : []).filter((c) => !claimed.has(c.id));
        if (candidates.length === 1) {
          cur = candidates[0];
          via = "loose";
        } else {
          cur = undefined;
        }
      }
    }
    if (!cur) {
      result.unmatchedEntryIds.push(entry.id);
      continue;
    }
    claimed.add(cur.id);
    if (via === "id") result.matchedById++;
    else if (via === "url") result.matchedByUrl++;
    else result.matchedByLoose++;
    const next = normalizeEntry(entry);
    if (cur.score !== next.score || cur.source !== next.source || cur.pin !== next.pin) {
      updates.push({ cur, next });
    }
  }

  if (updates.length === 0) return result;
  // 回滚快照：写前旧值（只含将被改动的行），与写入同一事务内捕获即同一一致性点
  result.rollback = updates.map(({ cur }) => ({ id: cur.id, score: cur.score, source: cur.source, pin: cur.pin }));
  await repo.withTransaction(async () => {
    for (const { cur, next } of updates) {
      await repo.run(
        "UPDATE sites SET popularity_score = ?, popularity_source = ?, popularity_pin = ? WHERE id = ?",
        [next.score, next.source, repo.db.dialect === "pg" ? next.pin : next.pin ? 1 : 0, cur.id],
      );
    }
  });
  result.changed = updates.length;
  return result;
}

/** 按回滚快照恢复 popularity 三列（幂等：值一致的行同样写回同值，无副作用）。 */
export async function restorePopularityScores(
  repo: Repository,
  rollback: PopularityRollbackRow[],
): Promise<number> {
  if (rollback.length === 0) return 0;
  await repo.withTransaction(async () => {
    for (const row of rollback) {
      await repo.run(
        "UPDATE sites SET popularity_score = ?, popularity_source = ?, popularity_pin = ? WHERE id = ?",
        [row.score, row.source, repo.db.dialect === "pg" ? row.pin : row.pin ? 1 : 0, row.id],
      );
    }
  });
  return rollback.length;
}

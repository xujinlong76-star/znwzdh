/**
 * 知名度回填（方案 A，2026-12-01）。
 *
 * 版本化数据文件（apps/api/src/popularity-data.json，由
 * scripts/build-popularity-data.mjs 从分数 CSV 生成）是知名度的事实源；
 * 本模块把分数写进 sites.popularity_* 三列，供 S2/S5/S6 排序键消费。
 *
 * 契约：
 *   - 匹配：site id 优先，规范化 URL（canonicalizeUrl）次之，宽松键
 *     （siteDedupeKey：剥 www、scheme 不敏感）兜底，再按同 host 中位条目
 *     （host-match，平台托管页不套用）与唯一父域条目（parent-domain）
 *     两级回退；歧义跳过不猜；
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
  /** 同 host 回退命中数：取该 host 全部条目的分数中位条目；平台托管页不计 */
  matchedByHost: number;
  /** 父域回退命中数：仅唯一父域且该父域唯一未认领条目；歧义跳过不计 */
  matchedByParent: number;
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

/** 取 URL 的 host（小写、去 www）；解析失败返回空串 */
function hostOfUrl(raw: string): string {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * 平台托管页（github/huggingface/aistudio/docs.*）：域分是平台总分而不是
 * 具体项目/页面分，宁可不给分，也不把平台总分错算到具体工具头上。
 */
function isPlatformHost(host: string): boolean {
  return (
    host === "github.com" ||
    host.endsWith(".github.com") ||
    host === "huggingface.co" ||
    host.endsWith(".huggingface.co") ||
    host.startsWith("aistudio.") ||
    host.startsWith("docs.")
  );
}

/** 二级公共后缀：父域回退不得越过注册域（com.cn 等不能当父域） */
const PUBLIC_SUFFIXES = new Set([
  "com.cn",
  "net.cn",
  "org.cn",
  "gov.cn",
  "edu.cn",
  "co.uk",
  "com.hk",
  "com.tw",
  "co.jp",
  "com.au",
  "com.sg",
]);

/** 同 host 多条目取中位条目（按 score 升序、url 升序定序；偶数取偏低者），确定性可复算 */
function medianEntry<T extends { score: number; url: string }>(items: T[]): T {
  const sorted = [...items].sort(
    (a, b) => a.score - b.score || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0),
  );
  return sorted[Math.floor((sorted.length - 1) / 2)]!;
}

// 归一化热度条目：分数裁到 0–100，空 source 记 null
function normalizeEntry(e: PopularityEntry): { score: number; source: string | null; pin: boolean } {
  const score = Number.isFinite(e.score) ? Math.min(100, Math.max(0, e.score)) : 0;
  const source = typeof e.source === "string" && e.source !== "" ? e.source : null;
  return { score, source, pin: e.pin === true };
}

/**
 * 批量写回站点热度分：id → canonicalizeUrl → 宽松键 → 同 host 中位条目 →
 * 唯一父域条目；只写变化行；返回改动结果。
 */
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
  const siteRows: CurrentRow[] = [];
  for (const r of rows) {
    const cur: CurrentRow = {
      id: String(r.id),
      url: String(r.url),
      score: Number(r.popularity_score ?? 0),
      source: r.popularity_source == null ? null : String(r.popularity_source),
      pin: Boolean(r.popularity_pin),
    };
    siteRows.push(cur);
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
    matchedByHost: 0,
    matchedByParent: 0,
    changed: 0,
    unmatchedEntryIds: [],
    rollback: [],
  };
  const updates: Array<{ cur: CurrentRow; next: { score: number; source: string | null; pin: boolean } }> = [];
  const claimed = new Set<string>();
  const consumedEntries = new Set<number>();
  // 条目按 host 归组（去 www），供同 host / 父域回退取分；index 用于精确追踪已认领条目
  const entriesByHost = new Map<string, Array<{ entry: PopularityEntry; index: number }>>();
  entries.forEach((entry, index) => {
    const host = hostOfUrl(entry.url ?? "");
    if (!host) return;
    const list = entriesByHost.get(host) ?? [];
    list.push({ entry, index });
    entriesByHost.set(host, list);
  });

  // 第一级：id → canonicalizeUrl → 宽松键（siteDedupeKey）
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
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
        // 同键多站歧义跳过不猜。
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
    if (!cur) continue;
    claimed.add(cur.id);
    consumedEntries.add(index);
    if (via === "id") result.matchedById++;
    else if (via === "url") result.matchedByUrl++;
    else result.matchedByLoose++;
    const next = normalizeEntry(entry);
    if (cur.score !== next.score || cur.source !== next.source || cur.pin !== next.pin) {
      updates.push({ cur, next });
    }
  }

  // 第二级：同 host 回退——取该 host 全部条目的中位条目（域知名度，非页面分）。
  // 平台托管页不套用；来源前缀 host-match: 可回溯；pin 不随域分扩散。
  for (const cur of siteRows) {
    if (claimed.has(cur.id)) continue;
    const host = hostOfUrl(cur.url);
    if (!host || isPlatformHost(host)) continue;
    const hostEntries = entriesByHost.get(host);
    if (!hostEntries || hostEntries.length === 0) continue;
    const chosen = medianEntry(hostEntries.map((h) => h.entry));
    if (!(chosen.score > 0)) continue;
    const source = chosen.source ? `host-match:${chosen.source}` : null;
    const next = normalizeEntry({ ...chosen, pin: false, source: source ?? "" });
    claimed.add(cur.id);
    result.matchedByHost++;
    for (const he of hostEntries) consumedEntries.add(he.index);
    if (cur.score !== next.score || cur.source !== next.source || cur.pin !== next.pin) {
      updates.push({ cur, next });
    }
  }

  // 第三级：父域回退——仅当唯一父域、且该父域恰有 1 条未被认领条目。
  // 多候选/多条目一律跳过不猜；来源前缀 parent-domain:；pin 不扩散。
  for (const cur of siteRows) {
    if (claimed.has(cur.id)) continue;
    const host = hostOfUrl(cur.url);
    if (!host) continue;
    const parts = host.split(".");
    const candidates: Array<{ parent: string; available: Array<{ entry: PopularityEntry; index: number }> }> = [];
    for (let i = 1; i < parts.length - 1; i++) {
      const parent = parts.slice(i).join(".");
      if (PUBLIC_SUFFIXES.has(parent)) break;
      const list = entriesByHost.get(parent);
      if (!list || list.length === 0) continue;
      const available = list.filter((h) => !consumedEntries.has(h.index));
      if (available.length > 0) candidates.push({ parent, available });
    }
    if (candidates.length !== 1) continue;
    const { available } = candidates[0]!;
    if (available.length !== 1) continue;
    const chosen = available[0]!;
    if (!(chosen.entry.score > 0)) continue;
    const source = chosen.entry.source ? `parent-domain:${chosen.entry.source}` : null;
    const next = normalizeEntry({ ...chosen.entry, pin: false, source: source ?? "" });
    claimed.add(cur.id);
    consumedEntries.add(chosen.index);
    result.matchedByParent++;
    if (cur.score !== next.score || cur.source !== next.source || cur.pin !== next.pin) {
      updates.push({ cur, next });
    }
  }

  result.unmatchedEntryIds = entries.filter((_, i) => !consumedEntries.has(i)).map((e) => e.id);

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

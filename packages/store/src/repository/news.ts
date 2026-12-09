/**
 * 快讯条目仓储（SPEC-NEWS-PILOT-2026-12-04 §2/§5）。
 *
 * 两条写入管道写同一张 news_items：
 *   A 人工撰写：insertNewsItem() → derived_from=NULL、status 默认 pending（待审）；
 *   C 数据派生：insertDerivedNewsItem() → derived_from='new-site'、直接 approved
 *     （系统从真实数据生成的「新收录 X 站」类事实，无需人工审核）。
 * 审核流（pending→approved）属后续，本模块只按冻结 Schema 落库与读取。
 */
import type { Repository } from "../repository.ts";

export type NewsStatus = "pending" | "approved" | "rejected";

export interface NewsItem {
  id: string;
  title: string;
  summary: string;
  sourceUrl: string | null;
  publishedAt: number;
  tags: string[];
  status: NewsStatus;
  derivedFrom: string | null;
  siteIds: string[];
}

export interface InsertNewsInput {
  id: string;
  title: string;
  summary?: string;
  sourceUrl?: string | null;
  publishedAt: number;
  tags?: string[];
  siteIds?: string[];
  now?: number;
}

function rowToNewsItem(row: Record<string, unknown>): NewsItem {
  return {
    id: String(row.id),
    title: String(row.title ?? ""),
    summary: String(row.summary ?? ""),
    sourceUrl: row.source_url == null ? null : String(row.source_url),
    publishedAt: Number(row.published_at ?? 0),
    tags: parseStringArray(row.tags),
    status: String(row.status) as NewsStatus,
    derivedFrom: row.derived_from == null ? null : String(row.derived_from),
    siteIds: parseStringArray(row.site_ids),
  };
}

function parseStringArray(raw: unknown): string[] {
  if (raw == null || raw === "") return [];
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === "string");
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((v) => typeof v === "string") ? parsed : [];
  } catch {
    return [];
  }
}

async function readBack(repo: Repository, id: string): Promise<NewsItem> {
  const rows = await repo.raw("SELECT * FROM news_items WHERE id = ?", [id]);
  if (!rows[0]) throw new Error("[news] 写入后无法读回 " + id);
  return rowToNewsItem(rows[0]);
}

/** A 管道：人工撰写，status 默认 pending（待审）。 */
export async function insertNewsItem(repo: Repository, input: InsertNewsInput): Promise<NewsItem> {
  const now = input.now ?? Date.now();
  await repo.run(
    `INSERT INTO news_items (id, title, summary, source_url, published_at, tags, status, derived_from, site_ids, created_at, updated_at)
     VALUES (?,?,?,?,?,?,'pending',NULL,?,?,?)`,
    [input.id, input.title, input.summary ?? "", input.sourceUrl ?? null, input.publishedAt,
     JSON.stringify(input.tags ?? []), JSON.stringify(input.siteIds ?? []), now, now],
  );
  return readBack(repo, input.id);
}

/**
 * C 管道：数据派生，derived_from 标记来源类型，直接 approved。
 * derivedFrom 必填且非空——防止人工内容误走免审通道。
 */
export async function insertDerivedNewsItem(
  repo: Repository,
  input: InsertNewsInput & { derivedFrom: string },
): Promise<NewsItem> {
  if (!input.derivedFrom || !input.derivedFrom.trim()) {
    throw new Error("[news] 派生快讯必须提供非空 derivedFrom");
  }
  const now = input.now ?? Date.now();
  await repo.run(
    `INSERT INTO news_items (id, title, summary, source_url, published_at, tags, status, derived_from, site_ids, created_at, updated_at)
     VALUES (?,?,?,?,?,?,'approved',?,?,?,?)`,
    [input.id, input.title, input.summary ?? "", input.sourceUrl ?? null, input.publishedAt,
     JSON.stringify(input.tags ?? []), input.derivedFrom, JSON.stringify(input.siteIds ?? []), now, now],
  );
  return readBack(repo, input.id);
}

export interface InsertDerivedNewsBatchResult {
  /** true = 该 derived_from 批次已存在行，整批跳过（幂等） */
  skipped: boolean;
  /** 本次实际插入条数（skipped 时恒 0） */
  inserted: number;
}

/**
 * W359：C 管道批次幂等写入（零 Schema 变更、零新索引）。
 *
 * 幂等键 = `derived_from` 批次标识（如 `new-site:2026-12-05`）：
 *   - 已有该批任意一行 → 整批跳过、返回 {skipped:true, inserted:0}，重跑行数不变；
 *   - 批内按 `siteIds[0]`（主站点）用 Set 去重，同一站点一批只插一次。
 *
 * 为什么不需要数据库唯一索引（架构师 W358 双签附注）：`site_ids` 是 JSON 文本列，
 * 跨方言表达式唯一索引不可共用 DDL；且站点 `created_at` 唯一确定其批次日、跨批不可能同站，
 * 加上「补跑只补最近 1 日、不回溯」，`(site_id, derived_from)` 组合语义上不会冲突，
 * 批次幂等 + 批内 Set 已等价覆盖。并发口径：批处理单实例（data_retention maxConcurrency=1）。
 *
 * 复杂度：幂等查询 O(N) 单次等值扫（日跑一次）+ 插入 O(K log N)（K=批内站点数 ≤ 抽样上限 5）。
 */
export async function insertDerivedNewsBatch(
  repo: Repository,
  input: { derivedFrom: string; items: InsertNewsInput[]; now?: number },
): Promise<InsertDerivedNewsBatchResult> {
  if (!input.derivedFrom || !input.derivedFrom.trim()) {
    throw new Error("[news] 派生快讯批量写入必须提供非空 derivedFrom");
  }
  const existing = await repo.raw(
    "SELECT COUNT(*) AS c FROM news_items WHERE derived_from = ?",
    [input.derivedFrom],
  );
  if (Number(existing[0]?.c ?? 0) > 0) return { skipped: true, inserted: 0 };

  const seen = new Set<string>();
  let inserted = 0;
  for (const item of input.items) {
    // 批内去重键 = 主站点（siteIds[0]）；无主站点的条目（理论上派生不应出现）跳过
    const primarySite = item.siteIds?.[0];
    if (!primarySite || seen.has(primarySite)) continue;
    seen.add(primarySite);
    await insertDerivedNewsItem(repo, { ...item, derivedFrom: input.derivedFrom, now: input.now ?? item.now });
    inserted += 1;
  }
  return { skipped: false, inserted };
}

/** 按 (status, published_at DESC) 列表，命中 news_items_published_idx；limit 钳制 1..50。 */
export async function listNewsItems(
  repo: Repository,
  options: { status?: NewsStatus; limit?: number } = {},
): Promise<NewsItem[]> {
  const limit = Math.min(50, Math.max(1, Math.floor(options.limit ?? 20)));
  const rows = options.status
    ? await repo.raw(
        "SELECT * FROM news_items WHERE status = ? ORDER BY published_at DESC, id ASC LIMIT ?",
        [options.status, limit],
      )
    : await repo.raw(
        "SELECT * FROM news_items ORDER BY published_at DESC, id ASC LIMIT ?",
        [limit],
      );
  return rows.map(rowToNewsItem);
}

export async function getNewsItem(repo: Repository, id: string): Promise<NewsItem | null> {
  const rows = await repo.raw("SELECT * FROM news_items WHERE id = ? LIMIT 1", [id]);
  return rows[0] ? rowToNewsItem(rows[0]) : null;
}

/** 审核流（pending → approved/rejected）：利用 SQLite/PG 受影响行数保证并发幂等，终态条目不被改写 */
export async function reviewNewsItem(
  repo: Repository,
  id: string,
  decision: "approved" | "rejected",
  now = Date.now(),
): Promise<{ changed: boolean; item: NewsItem | null }> {
  const changed = await repo.runCount(
    "UPDATE news_items SET status = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
    [decision, now, id],
  );
  return { changed: changed === 1, item: await getNewsItem(repo, id) };
}

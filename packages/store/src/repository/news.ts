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
  /** true = 该批次所有行均已存在、整批 conflict 忽略（幂等） */
  skipped: boolean;
  /** 本次实际插入条数（skipped 时恒 0） */
  inserted: number;
  /** 本批中因已存在而被 conflict 忽略的条数（并发输家为整批条数） */
  existing: number;
}

/**
 * W359 / 2026-12-08 总管裁定：C 管道批次幂等写入（数据库级原子性）。
 *
 * 幂等键 = `derived_from` 批次标识（如 `new-site:2026-12-05`）+ 批内主站点
 * `siteIds[0]`。写入改为**单条多行原子语句** `INSERT ... ON CONFLICT DO NOTHING`：
 *   - 首次写入：一条语句插完整批，返回 {skipped:false, inserted:N, existing:0}；
 *   - 同批重跑：所有行命中唯一索引、全部 conflict 忽略，返回
 *     {skipped:true, inserted:0, existing:N}，行数不变；
 *   - 双进程并发同批：SQLite 写锁 / PG 唯一索引保证只有一路真正写入，
 *     另一路整批 conflict，绝不重复写批（旧「先 COUNT 后 INSERT」在双连接下
 *     会两路都读到 0 而各插一遍，这正是本函数被改掉的原因）。
 *
 * 唯一索引 `news_items_derived_uniq` 由新增迁移
 * `20261208_news_derived_unique` 建立，键为 `(derived_from, site_ids[0])`：
 * `derived_from` 单独并不唯一（单条派生管道对每个新站都写 `'new-site'`），
 * 批次内主站点互异才是「一批每站至多一行」的正确判据（契约 §5 的
 * `UNIQUE(site_ids[0], derived_from)`）。
 *
 * 批内仍按 `siteIds[0]` 预去重，保证同站条目只有第一条进入本批 INSERT；
 * 无主站点的条目（理论上派生不应出现）跳过。
 *
 * 复杂度：单条 INSERT O(K log N)（K=批内站点数 ≤ 抽样上限 5）。
 */
export async function insertDerivedNewsBatch(
  repo: Repository,
  input: { derivedFrom: string; items: InsertNewsInput[]; now?: number },
): Promise<InsertDerivedNewsBatchResult> {
  if (!input.derivedFrom || !input.derivedFrom.trim()) {
    throw new Error("[news] 派生快讯批量写入必须提供非空 derivedFrom");
  }

  const seen = new Set<string>();
  const rows: InsertNewsInput[] = [];
  for (const item of input.items) {
    // 批内去重键 = 主站点（siteIds[0]）；无主站点的条目（理论上派生不应出现）跳过
    const primarySite = item.siteIds?.[0];
    if (!primarySite || seen.has(primarySite)) continue;
    seen.add(primarySite);
    rows.push(item);
  }
  if (rows.length === 0) return { skipped: false, inserted: 0, existing: 0 };

  const baseNow = input.now ?? Date.now();
  const placeholders = rows.map(() => "(?,?,?,?,?,?,'approved',?,?,?,?)").join(",");
  const params: unknown[] = [];
  for (const item of rows) {
    const rowNow = item.now ?? baseNow;
    params.push(
      item.id,
      item.title,
      item.summary ?? "",
      item.sourceUrl ?? null,
      item.publishedAt,
      JSON.stringify(item.tags ?? []),
      input.derivedFrom,
      JSON.stringify(item.siteIds ?? []),
      rowNow,
      rowNow,
    );
  }

  // 单条语句内完成整批插入；ON CONFLICT DO NOTHING 不指定目标，双方言都按
  // 命中的唯一约束忽略（SQLite / PG 同义），无需为表达式索引写方言专属 conflict target。
  const inserted = await repo.runCount(
    `INSERT INTO news_items (id, title, summary, source_url, published_at, tags, status, derived_from, site_ids, created_at, updated_at)
     VALUES ${placeholders}
     ON CONFLICT DO NOTHING`,
    params,
  );

  return { skipped: inserted === 0, inserted, existing: rows.length - inserted };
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

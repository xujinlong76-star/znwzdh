import { buildPgTsQuery, hanToTokens } from "@navhub/core";
import type { FtsHit, FullTextStore } from "./fts.ts";
import { escapeLike } from "./sql-like.ts";

/**
 * PostgreSQL 全文检索（tsvector）。
 *
 * 与 SQLite 侧的关键差异与取舍：
 *
 *  1. **不建物化 tsvector 列**。索引语料在写入期已由 navhub 自己分词
 *     （`sites.fts_tokens`，CJK 单字 + 二元组），因此这里在查询时用
 *     `to_tsvector('simple', fts_tokens)` 即时生成向量。
 *     代价是每次查询多一次表达式求值，收益是省掉一个需要触发器维护的冗余列
 *     （SQLite 侧则用 external-content FTS5，两边各有取舍）。
 *
 *  2. **用 simple 配置而不是 chinese/zhparser**：后者需要额外安装扩展，
 *     而 simple 配合我们自己产出的二元分词已经能正确命中中文子串，
 *     同时避免引入部署依赖。
 *
 *  3. **相关性排序 = ts_rank + 短语加成**。ts_rank 是词袋模型、忽略词序，
 *     会把「启动脚本」与「脚本启动」算作同分。为规避这一明显退化，
 *     额外对「查询串去空格后直接出现在标题中」施加固定加分，
 *     使精确名称能稳定排在模糊命中之前。
 */
export interface PgFtsLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
}

/** PostgreSQL 文本检索配置名 */
const CFG = "simple";

/** 语法错误只告警一次，避免每次搜索都刷日志 */
let pgFtsWarned = false;
/** pg_trgm 安装失败同样只告警一次（权限受限的托管库很常见） */
let pgTrgmWarned = false;

export class PgFtsStore implements FullTextStore {
  readonly kind = "pg-tsvector" as const;
  private db: PgFtsLike;
  private ready = false;

// PG 全文检索用传入的 PgRunner 发查询
  constructor(db: PgFtsLike) {
    this.db = db;
  }

  /**
   * 建 GIN 表达式索引。
   * 表达式索引必须与查询中的表达式**逐字一致**才可能被规划器使用，
   * 因此这里的 to_tsvector 写法与 search() 中完全相同。
   * 索引属于性能优化而非正确性依赖，建失败不阻断启动（例如权限受限）。
   */
  async init(): Promise<void> {
    if (this.ready) return;
    const colExpr = vectorExpr("fts_tokens");
    try {
      await this.db.query("CREATE INDEX IF NOT EXISTS sites_fts_idx ON sites USING gin (" + colExpr + ")");
      await this.db.query("CREATE INDEX IF NOT EXISTS sites_fts_title_idx ON sites USING gin (" + vectorExpr("title") + ")");
    } catch {
      // 索引失败不影响可用性
    }

    // 子串搜索（P1-3）：exact 通道的 `lower(col) LIKE '%term%'` 是前导通配符，
    // B-tree 用不上；pg_trgm 的 GIN 索引专门服务这种模式。表达式必须与
    // search.ts 中的 WHERE 逐字一致（否则规划器不会选中表达式索引）。
    // 托管 PG 常常不允许 CREATE EXTENSION：失败只是慢，不改变结果。
    try {
      await this.db.query("CREATE EXTENSION IF NOT EXISTS pg_trgm");
      await this.db.query("CREATE INDEX IF NOT EXISTS sites_trgm_title_idx ON sites USING gin (lower(title) gin_trgm_ops)");
      await this.db.query("CREATE INDEX IF NOT EXISTS sites_trgm_url_idx ON sites USING gin (lower(url) gin_trgm_ops)");
      await this.db.query("CREATE INDEX IF NOT EXISTS sites_trgm_desc_idx ON sites USING gin (lower(coalesce(description, '')) gin_trgm_ops)");
      await this.db.query("CREATE INDEX IF NOT EXISTS sites_trgm_pinyin_full_idx ON sites USING gin (pinyin_full gin_trgm_ops)");
      await this.db.query("CREATE INDEX IF NOT EXISTS sites_trgm_pinyin_initials_idx ON sites USING gin (pinyin_initials gin_trgm_ops)");
      await this.db.query("CREATE INDEX IF NOT EXISTS tags_trgm_name_idx ON tags USING gin (lower(name) gin_trgm_ops)");
      await this.db.query("CREATE INDEX IF NOT EXISTS tags_trgm_slug_idx ON tags USING gin (lower(slug) gin_trgm_ops)");
    } catch (err) {
      if (!pgTrgmWarned) {
        pgTrgmWarned = true;
        console.warn(
          "[navhub-fts-pg] pg_trgm 子串索引不可用，exact 通道将退化为顺序扫描（后续同类错误不再打印）：",
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    this.ready = true;
  }

// PG 全文检索：ts_rank + 标题精确短语加分；查询语法非法时只告警一次并返回空结果
  async search(query: string, limit: number): Promise<FtsHit[]> {
    await this.init();
    if (limit <= 0) return [];
    const match = buildPgTsQuery(query);
    if (!match) return [];

    // buildPgTsQuery 直接产出 PostgreSQL 语法（单引号词元 + :* 前缀 + | 连接）。
    // 此前这里复用 FTS5 的 `"term"*`，to_tsquery 会抛语法错误、被下面的 catch
    // 吞成空结果——standard 模式的全文通道因此静默失效。
    const tsquery = match;
    // 转义 LIKE 通配符：`%` / `_` 是用户输入，不能当模式元字符
    const phrase = escapeLike(query.replace(/\s+/g, ""));
    const vec = vectorExpr("s.fts_tokens");

    const sql = [
      "SELECT s.id AS site_id,",
      " (" + "ts_rank(" + vec + ", to_tsquery('" + CFG + "', $1))",
      "  + CASE WHEN $2 <> '' AND s.title ILIKE '%' || $2 || '%' ESCAPE '!' THEN 1.0 ELSE 0 END) AS score",
      " FROM sites s",
      " WHERE s.enabled = TRUE",
      "   AND s.deleted_at IS NULL",
      "   AND " + vec + " @@ to_tsquery('" + CFG + "', $1)",
      // 同分决胜键与 SQLite 侧对齐（CI 基线修复批）：title/url 内容键在前，
      // id 只兜真重复——PG 无决胜键时同分顺序由执行计划决定，跨环境不可复现。
      " ORDER BY score DESC, s.popularity_score DESC, s.sort ASC, s.title ASC, s.url ASC, s.id ASC",
      " LIMIT $3",
    ].join(" ");

    try {
      const res = await this.db.query(sql, [tsquery, phrase, limit]);
      const rows = res.rows as Array<{ site_id: unknown }>;
      return rows.map((r, i) => ({ siteId: String(r.site_id), rank: i + 1 }));
    } catch (err) {
      // tsquery 语法异常（例如查询串全是标点）不应让整次搜索失败。
      // 但**必须留下痕迹**：静默 return [] 会让「语法写错」与「真的没命中」
      // 在日志里长得一样——此前 FTS5 语法误用到 PG 就是这么潜伏下来的。
      if (!pgFtsWarned) {
        pgFtsWarned = true;
        console.warn(
          "[navhub-fts-pg] to_tsquery 解析失败，全文通道降级为空（后续同类错误不再打印）：",
          err instanceof Error ? err.message : String(err),
        );
      }
      return [];
    }
  }

// tsvector 即时计算、无物化索引可重建；仅确保 GIN 索引已建
  async rebuild(): Promise<void> {
    // tsvector 是即时计算的，没有需要重建的物化索引
    await this.init();
  }
}

/** 生成 `to_tsvector(simple, coalesce(col, ''))` 表达式（索引与查询必须逐字一致） */
function vectorExpr(col: string): string {
  return "to_tsvector('" + CFG + "', coalesce(" + col + ", ''))";
}

/**
 * 生成 PostgreSQL 侧的索引语料。
 * 与 SQLite 侧保持完全一致的形态，便于跨方言一致性测试。
 */
export function pgTokens(text: string): string {
  return hanToTokens(text);
}
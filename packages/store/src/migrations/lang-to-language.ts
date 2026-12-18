/**
 * S1 lang→language 归一 migration（William 拍板，规格 deliverables/product/facet-labels.md §4/§5）。
 *
 * 背景：生产/本地 site_facets 里中文站全落在扩展组 `lang`（实测 lang.zh 2956 行/生效 2915 站），
 * 而 core 唯一受控 key 是 `language`（facets.ts:16/129），搜索页有 language 映射却筛不到中文站。
 * 本迁移把 facet_key='lang' 归一为 'language'，值不变（当前仅 zh）。
 *
 * 安全设计：
 * 1. 主键 (site_id, facet_key, facet_value)：若同站已有 lang + language 双键，直接 UPDATE 会撞主键。
 *    迁移前先查双键冲突，命中即抛错 fail-closed（规格 §5 触发条件之一），不静默丢行。
 * 2. 幂等（A6）：UPDATE 只影响仍为 lang 的行；重跑影响 0 行。
 * 3. 回滚（A7）：限定 facet_value='zh'，不误改 language 下其它来源（如 en/multilingual）。
 *    只把已归一且值为 zh 的行改回 lang，归一前 language.zh=0 时等价于完全逆转。
 * 4. 双方言：SQLite 用 changes 取影响行数；PG 用 rowCount。
 */
import type { Db } from "../driver.ts";
import { toPgSql } from "../repository/dialect.ts";

// 真正的主键冲突：同站同时有 lang=zh 与 language=zh（归一后两者会撞同一主键三元组）。
// language=en 等其它值不算冲突——归一后 language=en 与 language=zh 共存是合法的。
const CONFLICT_SQL =
  "SELECT a.site_id FROM site_facets a JOIN site_facets b ON a.site_id = b.site_id " +
  "WHERE a.facet_key = 'lang' AND a.facet_value = 'zh' AND b.facet_key = 'language' AND b.facet_value = 'zh' LIMIT 1";
const UPGRADE_SQL = "UPDATE site_facets SET facet_key = 'language' WHERE facet_key = 'lang'";
const ROLLBACK_SQL = "UPDATE site_facets SET facet_key = 'lang' WHERE facet_key = 'language' AND facet_value = 'zh'";

function helpers(db: Db) {
  const isSqlite = db.dialect !== "pg" && !!db.sqlite;
  const read = async (sql: string): Promise<unknown[]> => {
    if (isSqlite) {
      const r = db.sqlite!.prepare(sql).all() as unknown;
      return (r && typeof (r as Promise<unknown>).then === "function" ? await r : r) as unknown[];
    }
    if (!db.pg) throw new Error("[lang→language] PG 方言缺少 pg 连接");
    return (await db.pg.query(toPgSql(sql), [])).rows as unknown[];
  };
  const write = async (sql: string): Promise<number> => {
    if (isSqlite) {
      const r = db.sqlite!.prepare(sql).run() as unknown;
      const done = (r && typeof (r as Promise<unknown>).then === "function" ? await r : r) as { changes?: number };
      return Number(done?.changes ?? 0);
    }
    if (!db.pg) throw new Error("[lang→language] PG 方言缺少 pg 连接");
    const r = await db.pg.query(toPgSql(sql), []);
    return Number((r as { rowCount?: number }).rowCount ?? 0);
  };
  return { read, write };
}

/** 归一：lang → language（幂等；有双键冲突则拒绝） */
export async function migrateLangToLanguage(db: Db): Promise<{ changed: number }> {
  const { read, write } = helpers(db);
  const conflicts = await read(CONFLICT_SQL);
  if (conflicts.length > 0) {
    throw new Error(
      "[lang→language] 同站同时存在 lang 与 language 分面（主键冲突风险），拒绝迁移；请先人工消歧",
    );
  }
  return { changed: await write(UPGRADE_SQL) };
}

/** 回滚：仅把 language=zh 改回 lang（不动 en/multilingual 等来源） */
export async function rollbackLangToLanguage(db: Db): Promise<{ changed: number }> {
  const { write } = helpers(db);
  return { changed: await write(ROLLBACK_SQL) };
}

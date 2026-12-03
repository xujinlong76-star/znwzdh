import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * W306：生产搜索通道的墓碑过滤守卫（钉机制，不钉行号）。
 *
 * W303 实算：sites 6312 行含 272 墓碑，sites_fts 同数；FTS MATCH 实测 4 命中里 3 墓碑。
 * 用户结果不泄漏墓碑完全依赖查询层 `deleted_at IS NULL` + `enabled` 双过滤——
 * 任何新通道漏掉其中一个，墓碑就静默泄进用户结果。
 *
 * 机制：从源码提取每个反引号 SQL 模板块，凡「直接 FROM sites 且产出用户候选」
 * 的块必须在**同一块内**同时含 deleted_at 与 enabled；跨块拼接的（browse 用
 * wheres 数组）单独断言其 wheres 初始化含双过滤。非召回块（COUNT/元数据补充/
 * 字典）显式列白名单并断言白名单仍存在，防止有人借白名单藏新漏过滤查询。
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FTS_SRC = readFileSync(ROOT + "packages/store/src/fts.ts", "utf8");
const SEARCH_SRC = readFileSync(ROOT + "packages/store/src/search.ts", "utf8");
// W306 补充：契约 §4 列三处过滤源，PG 侧 fts-pg.ts 用的是数组 join(" ") 拼 SQL，
// 不是反引号模板——单独按 `const sql = [` 锚点抓整块，不能靠 siteQueryBlocks 的模板正则。
const FTS_PG_SRC = readFileSync(ROOT + "packages/store/src/fts-pg.ts", "utf8");

/**
 * 提取所有反引号模板中「产出 sites 行」的 SQL 块：
 * 既匹配 `FROM sites`，也匹配 FTS 那种 `FROM ${table} JOIN sites`（真实召回点）。
 * 模板内 ${...} 插值保留为文本。注释里的伪 SQL 块靠「必须含 SELECT」排除。
 */
function siteQueryBlocks(src: string): Array<{ sql: string; index: number }> {
  const out: Array<{ sql: string; index: number }> = [];
  const re = /`([^`]*\b(?:FROM\s+sites|JOIN\s+sites)\b[^`]*)`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const sql = m[1]!;
    if (!/\bSELECT\b/.test(sql)) continue; // 注释里的说明性片段，不是活查询
    // 被嵌入其它查询的子句片段（以 "(" 开头，如 multiToken 的 `(id IN (…))`），
    // 其外层 `SELECT id FROM sites WHERE enabled AND deleted_at AND ${clauses}` 才带双过滤，
    // 片段本身不是独立召回查询——排除，否则守卫会误报。
    if (/^\s*\(/.test(sql)) continue;
    out.push({ sql, index: m.index });
  }
  return out;
}

const hasDeleted = (s: string) => /\bdeleted_at\s+IS\s+NULL\b/.test(s);
const hasEnabled = (s: string) => /\benabled\b/.test(s);

describe("W306 搜索通道墓碑过滤守卫", () => {
  const blocks = [...siteQueryBlocks(FTS_SRC).map((b) => ({ ...b, file: "fts.ts" })),
                  ...siteQueryBlocks(SEARCH_SRC).map((b) => ({ ...b, file: "search.ts" }))];

  it("提取到预期的 FROM sites 查询块（≥10，防正则漂移导致假绿）", () => {
    expect(blocks.length).toBeGreaterThanOrEqual(10);
  });

  it.each(blocks.map((b) => [b.file + "@" + b.index, b] as const))(
    "%s 的 FROM sites 查询块必须含 deleted_at + enabled 双过滤（或在白名单内）",
    (_id, b) => {
      // 白名单：非「用户候选召回」的查询，逐条写明理由。
      // 1) fts init 的存活计数（只统计，不召回；本身就带 deleted_at）
      // 2) loadPersonalizable 元数据补充（只对已召回 id 取 category/tags，召回集已过滤）
      const isFtsCount = b.file === "fts.ts" && b.sql.includes("COUNT(*)");
      const isPersonalizable = b.file === "search.ts" && b.sql.includes("s.id IN (${chunk.map");
      const isWhitelist = isFtsCount || isPersonalizable;
      if (isWhitelist) {
        expect(hasDeleted(b.sql) || isPersonalizable, "白名单查询仍应带 deleted_at（元数据补充用 s. 前缀）").toBe(true);
        return;
      }
      // browse 通道的 FROM sites 用 ${wheres.join(" AND ")} 拼条件：双过滤在 wheres 初始化里。
      const isBrowse = b.sql.includes("${wheres.join(\" AND \")}");
      if (isBrowse) {
        expect(SEARCH_SRC).toMatch(/const wheres: string\[\] = \[`enabled = \$\{this\.enabled\}`, "deleted_at IS NULL"\]/);
        return;
      }
      expect(hasDeleted(b.sql), `${b.file} 查询块缺 deleted_at IS NULL：${b.sql.slice(0, 120)}`).toBe(true);
      expect(hasEnabled(b.sql), `${b.file} 查询块缺 enabled：${b.sql.slice(0, 120)}`).toBe(true);
    },
  );

  it("每个白名单理由仍成立（防白名单膨胀掩盖新漏过滤查询）", () => {
    expect(siteQueryBlocks(FTS_SRC).filter((b) => b.sql.includes("COUNT(*)")).length).toBe(1);
    expect(SEARCH_SRC).toContain("loadPersonalizable");
    expect(SEARCH_SRC).toContain("s.deleted_at IS NULL");
  });

  it("契约 §4 第三处：PG 通道 fts-pg.ts 的 search() 必须含 enabled=TRUE 与 deleted_at IS NULL", () => {
    // SQL 由数组 join(" ") 拼成，抓 `const sql = [` 到 `.join(" ")` 之间的整块。
    const anchor = "const sql = [";
    const start = FTS_PG_SRC.indexOf(anchor);
    expect(start, "fts-pg.ts 的 const sql = [ 锚点丢失").toBeGreaterThan(-1);
    const end = FTS_PG_SRC.indexOf('.join(" ")', start);
    expect(end, ".join(\" \") 锚点丢失").toBeGreaterThan(start);
    const pgSql = FTS_PG_SRC.slice(start, end);
    expect(pgSql).toContain("FROM sites s");
    expect(/\bs\.enabled\s*=\s*TRUE\b/.test(pgSql), "PG 通道缺 s.enabled = TRUE").toBe(true);
    expect(/\bs\.deleted_at\s+IS\s+NULL\b/.test(pgSql), "PG 通道缺 s.deleted_at IS NULL").toBe(true);
  });
});

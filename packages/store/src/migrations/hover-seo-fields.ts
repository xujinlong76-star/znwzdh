/**
 * 悬停/SEO 文案回填与回滚（2026-12-24 方案A）。
 * 数据源 hover-seo-copy-1224.json：千问批次1+2 共100站文案中已映射现有
 * 站点的71站（字数合规、已剥离「待核」编辑标记，价格/地区表述均为
 * 「以站内为准」式对冲句、无金额）；29未匹配站不造站不灌，52项待核
 * 不以标记形态上线。列由 COLUMN_ALTERS 补齐，本迁移只做数据回填记账。
 * 口径：按 sites.url 主机名匹配（www 与裸域等价）；只填 NULL 字段，
 * 已有编辑值永不覆盖；回滚只清与本批文案逐字相等的值。
 */
import copyJson from "./hover-seo-copy-1224.json" with { type: "json" };
import { toPgSql } from "../repository/dialect.ts";
import type { DbRow } from "../driver.ts";
import type { MigrationDb } from "../migrate.ts";

interface HoverSeoCopy {
  name: string;
  navId: string;
  navHref: string;
  hosts: string[];
  hoverDescription: string;
  seoDescription: string;
}

// 静态导入：esbuild 打包 API 单文件时 JSON 内联进产物，部署只 scp
// dist/main.mjs、无旁置文件，运行时读文件必 ENOENT（2026-12-24 复核阻塞）。
const COPY = copyJson as HoverSeoCopy[];

function hostKey(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

const BY_HOST = new Map<string, HoverSeoCopy>();
for (const entry of COPY) {
  for (const host of entry.hosts) BY_HOST.set(hostKey(host), entry);
}

async function readRows(db: MigrationDb, sql: string): Promise<DbRow[]> {
  if (db.dialect !== "pg" && db.sqlite) {
    const raw: unknown = db.sqlite.prepare(sql).all();
    return (raw && typeof (raw as Promise<unknown>).then === "function" ? await raw : raw) as DbRow[];
  }
  if (db.pg) return (await db.pg.query(toPgSql(sql), [])).rows as DbRow[];
  throw new Error("数据迁移需要可用的 SQLite 或 PostgreSQL 连接");
}

async function writeRow(db: MigrationDb, sql: string, params: unknown[]): Promise<void> {
  if (db.dialect !== "pg" && db.sqlite) {
    const raw: unknown = db.sqlite.prepare(sql).run(...params);
    if (raw && typeof (raw as Promise<unknown>).then === "function") await raw;
    return;
  }
  if (!db.pg) throw new Error("数据迁移需要可用的 SQLite 或 PostgreSQL 连接");
  await db.pg.query(toPgSql(sql), params);
}

function matchCopy(url: unknown): HoverSeoCopy | undefined {
  if (typeof url !== "string") return undefined;
  try {
    return BY_HOST.get(hostKey(new URL(url).hostname));
  } catch {
    return undefined;
  }
}

/** @returns 本次写入字段的行数（hover/seo 任一补齐即计一行） */
export async function migrateHoverSeoFields(db: MigrationDb): Promise<number> {
  const rows = await readRows(
    db,
    "SELECT id, url, hover_description, seo_description FROM sites WHERE hover_description IS NULL OR seo_description IS NULL",
  );
  let written = 0;
  for (const row of rows) {
    const copy = matchCopy(row.url);
    if (!copy) continue;
    const hover = row.hover_description == null ? copy.hoverDescription : null;
    const seo = row.seo_description == null ? copy.seoDescription : null;
    if (hover == null && seo == null) continue;
    // 内容补齐同事务 bump updated_at，推进 sitemap lastmod（PR-B 写纪律）。
    await writeRow(
      db,
      "UPDATE sites SET hover_description = COALESCE(hover_description, ?), seo_description = COALESCE(seo_description, ?), updated_at = ? WHERE id = ?",
      [hover, seo, Date.now(), String(row.id)],
    );
    written += 1;
  }
  return written;
}

/** 回滚：只清与本批文案逐字相等的值，编辑改过的一律保留；列保留。 */
export async function rollbackHoverSeoFields(db: MigrationDb): Promise<number> {
  const rows = await readRows(
    db,
    "SELECT id, url, hover_description, seo_description FROM sites WHERE hover_description IS NOT NULL OR seo_description IS NOT NULL",
  );
  let cleared = 0;
  for (const row of rows) {
    const copy = matchCopy(row.url);
    if (!copy) continue;
    const clearHover = row.hover_description === copy.hoverDescription;
    const clearSeo = row.seo_description === copy.seoDescription;
    if (!clearHover && !clearSeo) continue;
    await writeRow(
      db,
      `UPDATE sites SET ${clearHover ? "hover_description = NULL" : "hover_description = hover_description"}, ${clearSeo ? "seo_description = NULL" : "seo_description = seo_description"}, updated_at = ? WHERE id = ?`,
      [Date.now(), String(row.id)],
    );
    cleared += 1;
  }
  return cleared;
}

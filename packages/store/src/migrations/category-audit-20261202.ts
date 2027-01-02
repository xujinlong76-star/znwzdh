/**
 * 2026-12-02 分类深审纠正迁移（版本 20261202_category_audit_fixes）。
 *
 * 背景：全站 6,149 站分类归属深审（证据 ~/workspace/verify-logs/category-audit-1202/，
 * 报告 docs/CATEGORY-AUDIT-2026-12-02.md）确认 547 站错归：设计工具误入社媒运营、
 * 政府机构误入财经新闻/独立媒体、AI 会议转写误入视频会议、MCP SDK 误入语言运行时等。
 *
 * 守卫（幂等且不覆盖后来的手工纠正）：
 * - 按 URL 精确匹配站点；仅当站点当前分类 slug 等于审计时的原分类（from）时才移动；
 * - 已在目标分类 → 跳过；当前分类既非 from 也非 to（审计后已被他人改过）→ 跳过并计数；
 * - 目标分类不存在或是一级根 → 跳过并计数，绝不造悬空外键；
 * - 移动时清掉与新分类不一致的旧 sub_category_id 副指针（主指针口径见 categories.ts）；
 * - 不动 popularity_score / popularity_pin / status，只改 category_id 与 updated_at。
 *
 * 附带：SEKO（seko.com）标题与简介纠正——意大利 Seko S.p.A. 是化学计量泵与
 * 测量控制仪器厂商，不是传感器厂商；标题与商汤 Seko 同名易混，改带限定词。
 */

import type { Db } from "../driver.ts";
import type { DbRow } from "../driver.ts";
import { withMigrationTransaction } from "../migrate.ts";
import { toPgSql } from "../repository/dialect.ts";
import { CATEGORY_AUDIT_20261202_MOVES } from "./category-audit-20261202-data.ts";

function isRecord(value: unknown): value is DbRow {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function rowsFromUnknown(value: unknown): DbRow[] {
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new TypeError("数据库查询未返回对象行数组");
  }
  return value;
}

export interface CategoryAuditMigrationResult {
  moved: number;
  alreadyAtTarget: number;
  skippedChangedSinceAudit: number;
  skippedMissingSite: number;
  skippedBadTarget: number;
  sekoFixed: number;
}

export async function migrateCategoryAudit20261202(
  db: Db,
): Promise<CategoryAuditMigrationResult> {
  return withMigrationTransaction(db, async (txDb) => {
    const isSqlite = txDb.dialect !== "pg" && !!txDb.sqlite;
    const read = async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
      if (isSqlite) {
        // SqliteRunner 的 prepare 形状按 unknown 声明（libsql 垫片可同期可异步）：
        // 先落 unknown 再按 thenable 收窄，与 migrate.ts 的 isThenable 同口径。
        const maybe: unknown = txDb.sqlite!.prepare(sql).all(...params);
        return rowsFromUnknown(isThenable(maybe) ? await maybe : maybe);
      }
      if (!txDb.pg) return [];
      return rowsFromUnknown((await txDb.pg.query(toPgSql(sql), params)).rows);
    };
    const write = async (sql: string, params: unknown[] = []): Promise<number> => {
      if (isSqlite) {
        const maybe: unknown = txDb.sqlite!.prepare(sql).run(...params);
        const r = maybe && typeof (maybe as { then?: unknown }).then === "function"
          ? await (maybe as PromiseLike<{ changes?: number }>)
          : (maybe as { changes?: number });
        return Number(r?.changes ?? 0);
      }
      if (txDb.pg) {
        const r = await txDb.pg.query(toPgSql(sql), params);
        return Number(r.rowCount ?? 0);
      }
      return 0;
    };

    const result: CategoryAuditMigrationResult = {
      moved: 0,
      alreadyAtTarget: 0,
      skippedChangedSinceAudit: 0,
      skippedMissingSite: 0,
      skippedBadTarget: 0,
      sekoFixed: 0,
    };
    const now = Date.now();

    // 分类 slug → {id, parentId}，一次读全
    const catRows = await read("SELECT id, slug, parent_id FROM categories");
    const catBySlug = new Map<string, { id: string; parentId: string | null }>();
    const slugById = new Map<string, string>();
    for (const r of catRows) {
      catBySlug.set(String(r.slug), { id: String(r.id), parentId: r.parent_id ? String(r.parent_id) : null });
      slugById.set(String(r.id), String(r.slug));
    }

    for (const move of CATEGORY_AUDIT_20261202_MOVES) {
      const target = catBySlug.get(move.to);
      if (!target || !target.parentId) {
        result.skippedBadTarget++;
        continue;
      }
      const sites = await read(
        "SELECT id, category_id, sub_category_id FROM sites WHERE url = ? AND deleted_at IS NULL",
        [move.url],
      );
      if (sites.length === 0) {
        result.skippedMissingSite++;
        continue;
      }
      for (const site of sites) {
        const currentSlug = slugById.get(String(site.category_id)) ?? null;
        if (currentSlug === move.to) {
          result.alreadyAtTarget++;
          continue;
        }
        if (currentSlug !== move.from) {
          result.skippedChangedSinceAudit++;
          continue;
        }
        const changed = await write(
          "UPDATE sites SET category_id = ?, sub_category_id = CASE WHEN sub_category_id IS NOT NULL AND sub_category_id <> ? THEN NULL ELSE sub_category_id END, updated_at = ? WHERE id = ?",
          [target.id, target.id, now, site.id],
        );
        if (changed > 0) result.moved++;
      }
    }

    // SEKO 标题/简介纠正（守卫：仅当标题仍为裸「Seko」时改，避免覆盖后来编辑）
    result.sekoFixed = await write(
      "UPDATE sites SET title = ?, description = ?, updated_at = ? WHERE url = ? AND title = 'Seko' AND deleted_at IS NULL",
      [
        "SEKO（工业计量泵与测控仪器）",
        "意大利 SEKO 集团官网，主营化学计量泵（蠕动泵/电磁泵）与水处理、清洁卫生领域的测量控制仪器。",
        now,
        "http://www.seko.com/global",
      ],
    );
    // SEKO 旧标签 ai-视频 是误归 AI 视频时代的残留，一并换成计量泵相关标签（守卫：仅当旧标签在时）
    const sekoRows = await read(
      "SELECT id FROM sites WHERE url = ? AND deleted_at IS NULL",
      ["http://www.seko.com/global"],
    );
    if (sekoRows[0]) {
      const sekoId = String(sekoRows[0].id);
      const stale = await read(
        "SELECT tag_id FROM site_tags WHERE site_id = ? AND tag_id = 'ai-视频'",
        [sekoId],
      );
      if (stale.length > 0) {
        await write("DELETE FROM site_tags WHERE site_id = ?", [sekoId]);
        await write("INSERT INTO site_tags (site_id, tag_id) VALUES (?, ?)", [sekoId, "工业制造"]);
        await write("INSERT INTO site_tags (site_id, tag_id) VALUES (?, ?)", [sekoId, "计量泵"]);
      }
    }

    console.info(
      `[migrate] category_audit_20261202 完成：移动 ${result.moved}，已在目标 ${result.alreadyAtTarget}，` +
        `审计后已改跳过 ${result.skippedChangedSinceAudit}，站点缺失跳过 ${result.skippedMissingSite}，` +
        `目标无效跳过 ${result.skippedBadTarget}，SEKO 纠正 ${result.sekoFixed}`,
    );
    return result;
  });
}

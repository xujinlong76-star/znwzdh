/**
 * 站点标签与分面维护（自 sites.ts 抽出，ARCH-07 冻结止血）。
 *
 * 语义与抽出前逐字一致：setSiteTags 按解析后的 tag_id 去重（防
 * site_tags_unique_idx 撞键整事务回滚）；upsertTag 先别名/规范解析
 * 再新建；setSiteFacets 是管理员全量替换语义，fillSiteFacetIfAbsent
 * 是自动推导回填语义（只填空缺、绝不覆盖人工值）。
 */
import { randomUUID } from "node:crypto";
import { isFacetMissingSentinel, isLegacySceneFallback } from "@navhub/core";
import type { Repository } from "../repository.ts";
import { chunkList, inPredicate } from "../sql-in.ts";
import { slugify } from "./dialect.ts";

/**
 * 重写站点的标签关联。
 *
 * 这里**必须按解析后的 tag_id 去重**：一次请求里传两个等价标签名（"AI" 与 "ai"、
 * trim 后同值、或 slugify 同值）时，upsertTag 会把它们解析到同一个 tag_id，
 * 逐条 INSERT 就撞上 site_tags_unique_idx(site_id, tag_id)，整个事务回滚 ——
 * 表现为 PATCH /api/sites 直接 500。按 tag_id 去重同时也让「标签是集合」的
 * 语义成立（与 insertSitesBulk 的处理一致；那里曾专门注释过本函数不去重）。
 */
export async function setSiteTags(repo: Repository, siteId: string, tagNames: string[]): Promise<void> {
  return repo.withTransaction(async () => {
    await repo.run("DELETE FROM site_tags WHERE site_id = ?", [siteId]);
    const seen = new Set<string>();
    for (const raw of tagNames) {
      const name = raw.trim();
      if (!name) continue;
      const slug = slugify(name);
      const tagId = await repo.upsertTag(name, slug);
      if (seen.has(tagId)) continue;
      seen.add(tagId);
      await repo.run("INSERT INTO site_tags (site_id, tag_id) VALUES (?, ?)", [siteId, tagId]);
    }
  });
}

/** 取标签 id：先按名称 / 别名解析，已存在直接返回；不存在则新建并返回新 id。 */
export async function upsertTag(repo: Repository, name: string, slug: string, group = "topic"): Promise<string> {
  // 1. 尝试别名或已存在规范标签解析 (SKOS altLabel 归一化)
  const resolved = await repo.resolveTag(name);
  if (resolved) return resolved.id;
  const resolvedBySlug = await repo.resolveTag(slug);
  if (resolvedBySlug) return resolvedBySlug.id;

  const found = await repo.raw("SELECT id FROM tags WHERE slug = ? LIMIT 1", [slug]);
  if (found[0]) return String(found[0].id);
  const id = randomUUID();
  await repo.run(
    "INSERT INTO tags (id, name, slug, group_name, created_at) VALUES (?,?,?,?,?)",
    [id, name, slug, group, Date.now()],
  );
  return id;
}

/* ------------------------------------------------------------------ *
 * 分面属性维护与检索 (Faceted Taxonomy Operations)
 * ------------------------------------------------------------------ */

export async function setSiteFacets(
  repo: Repository,
  siteId: string,
  rawFacets: Record<string, string[] | string | null | undefined>,
): Promise<void> {
  return repo.withTransaction(async () => {
    // PG 的空分面键无行可锁；人工替换和批量回填都先锁所属站点。
    if (repo.db.dialect === "pg") await repo.raw("SELECT id FROM sites WHERE id = ? FOR UPDATE", [siteId]);
    await repo.run("DELETE FROM site_facets WHERE site_id = ?", [siteId]);
    for (const [rawKey, rawVals] of Object.entries(rawFacets)) {
      const key = rawKey.trim().toLowerCase();
      if (!key) continue;
      const values = Array.isArray(rawVals)
        ? rawVals
            .map((v) => String(v).trim().toLowerCase())
            .filter((v) => Boolean(v) && !isFacetMissingSentinel(v))
        : typeof rawVals === "string" && rawVals.trim() && !isFacetMissingSentinel(rawVals)
          ? [rawVals.trim().toLowerCase()]
          : [];
      const deduped = [...new Set(values)];
      for (const val of deduped) {
        await repo.run(
          "INSERT INTO site_facets (site_id, facet_key, facet_value) VALUES (?, ?, ?)",
          [siteId, key, val],
        );
      }
    }
  });
}

/**
 * A3 回填专用：仅当站点在该 facet_key 下**一行都没有**时才插入一个值。
 *
 * 与 setSiteFacets（全量替换）的分工：setSiteFacets 是管理员编辑语义；
 * 本函数是自动推导回填语义——推导结果可信度低于人工标注，绝不能覆盖
 * 已有值（包括管理员把 pricing 改成确定值、或种子数据自带的分面）。
 * 单条 INSERT ... WHERE NOT EXISTS 完成判断+写入，SQLite/PG 通用，
 * 并发下也不会重复插（site_facets 有唯一约束兜底时更稳）。
 */
export async function fillSiteFacetIfAbsent(
  repo: Repository,
  siteId: string,
  facetKey: string,
  facetValue: string,
): Promise<void> {
  const key = facetKey.trim().toLowerCase();
  const val = facetValue.trim().toLowerCase();
  if (!key || !val || isFacetMissingSentinel(val)) return;
  await repo.run(
    `INSERT INTO site_facets (site_id, facet_key, facet_value)
     SELECT ?, ?, ? WHERE NOT EXISTS (
       SELECT 1 FROM site_facets WHERE site_id = ? AND facet_key = ?
     )`,
    [siteId, key, val, siteId, key],
  );
}

function normalizedValues(values: string[]): string[] {
  return [...new Set(values.map((v) => v.trim().toLowerCase()).filter((v) => v && !isFacetMissingSentinel(v)))];
}

/** 多值版 fill-if-absent：分面键整体缺失时一次写入全部推导值，已有任一值则整键跳过（人工标注不被推导稀释）。 */
export async function fillSiteFacetsIfAbsent(
  repo: Repository,
  siteId: string,
  facetKey: string,
  facetValues: string[],
): Promise<number> {
  const key = facetKey.trim().toLowerCase();
  const values = normalizedValues(facetValues);
  if (!key || values.length === 0) return 0;
  return repo.withTransaction(async () => {
    const existing = await repo.raw(
      "SELECT facet_value FROM site_facets WHERE site_id = ? AND facet_key = ? LIMIT 1",
      [siteId, key],
    );
    if (existing.length > 0) return 0;
    for (const val of values) {
      await repo.run("INSERT INTO site_facets (site_id, facet_key, facet_value) VALUES (?, ?, ?)", [siteId, key, val]);
    }
    return values.length;
  });
}

export interface SiteFacetFill {
  siteId: string;
  facetKey: string;
  values: string[];
  /** 只允许治愈 scene 的旧二元组；空数组表示清掉旧签名。 */
  healLegacyScene?: boolean;
}

/** 返回与输入逐项对应的新增行数；治愈项按站计（含清空），跳过项为 0。 */
export async function fillSiteFacetsBatch(repo: Repository, fills: SiteFacetFill[]): Promise<number[]> {
  if (!fills.length) return [];
  const ids = [...new Set(fills.map((f) => f.siteId))].sort();
  const pair = (id: string, key: string) => JSON.stringify([id, key]);
  return repo.withTransaction(async () => {
    // SQLite 的 BEGIN IMMEDIATE 已串行化写；PG 按固定顺序锁站，避免与人工替换交错。
    const existing = new Map<string, string[]>();
    for (const part of chunkList(ids)) {
      if (repo.db.dialect === "pg") {
        const lock = inPredicate("id", part);
        await repo.raw(`SELECT id FROM sites WHERE ${lock.sql} ORDER BY id FOR UPDATE`, lock.params);
      }
      const pred = inPredicate("site_id", part);
      const rows = await repo.raw(`SELECT site_id, facet_key, facet_value FROM site_facets WHERE ${pred.sql}`, pred.params);
      for (const row of rows) {
        // 与 rowToSite 的读侧归一一致，旧库的 PRICING 也算已有 pricing。
        const key = pair(String(row.site_id), String(row.facet_key).trim().toLowerCase());
        const values = existing.get(key) ?? [];
        values.push(String(row.facet_value));
        existing.set(key, values);
      }
    }

    const counts = fills.map(() => 0);
    const owners = new Map<string, number>();
    const healIds: string[] = [];
    const inserts: string[][] = [];
    for (const [i, fill] of fills.entries()) {
      const key = fill.facetKey.trim().toLowerCase();
      const ref = pair(fill.siteId, key);
      if (!key || owners.has(ref)) continue;
      const stored = existing.get(ref);
      const values = normalizedValues(fill.values);
      if (key === "scene" && fill.healLegacyScene) {
        // 签名探测后管理员可能已改过值，必须在写锁内再确认。
        if (stored && !isLegacySceneFallback(stored)) continue;
        if (stored) healIds.push(fill.siteId);
        counts[i] = 1;
      } else if (stored || !values.length) continue;
      owners.set(ref, i);
      for (const value of values) inserts.push([fill.siteId, key, value]);
    }

    for (const part of chunkList(healIds)) {
      const pred = inPredicate("site_id", part);
      await repo.run(`DELETE FROM site_facets WHERE LOWER(TRIM(facet_key)) = 'scene' AND ${pred.sql}`, pred.params);
    }
    // 一行三个绑定参数，给 SQLite 旧构建的 999 上限留余量。跨片多值键在同一事务提交。
    const rowsPerInsert = 300;
    for (let start = 0; start < inserts.length; start += rowsPerInsert) {
      const rows = inserts.slice(start, start + rowsPerInsert);
      const inserted = await repo.raw(
        `INSERT INTO site_facets (site_id, facet_key, facet_value) VALUES ${rows.map(() => "(?,?,?)").join(",")}
         ON CONFLICT DO NOTHING RETURNING site_id, facet_key`, rows.flat(),
      );
      for (const row of inserted) {
        const i = owners.get(pair(String(row.site_id), String(row.facet_key)))!;
        if (row.facet_key !== "scene" || !fills[i]!.healLegacyScene) counts[i] = counts[i]! + 1;
      }
    }
    return counts;
  });
}

/**
 * 单键替换分面值（只动该 facet_key，其余键不动；空数组=清掉该键）。
 * 仅供存量污染治愈（如 scene 旧兜底签名重导）——人工标注保护由调用方
 * 的签名判定负责，本函数不做推导、不猜值。
 */
export async function replaceSiteFacetValues(
  repo: Repository,
  siteId: string,
  facetKey: string,
  facetValues: string[],
): Promise<void> {
  const key = facetKey.trim().toLowerCase();
  if (!key) return;
  const values = normalizedValues(facetValues);
  return repo.withTransaction(async () => {
    await repo.run("DELETE FROM site_facets WHERE site_id = ? AND facet_key = ?", [siteId, key]);
    for (const val of values) {
      await repo.run("INSERT INTO site_facets (site_id, facet_key, facet_value) VALUES (?, ?, ?)", [siteId, key, val]);
    }
  });
}

// 取某站点的全部分面（facet_key → 取值列表）
export async function getSiteFacets(repo: Repository, siteId: string): Promise<Record<string, string[]>> {
  const rows = await repo.raw(
    "SELECT facet_key, facet_value FROM site_facets WHERE site_id = ? ORDER BY facet_key ASC, facet_value ASC",
    [siteId],
  );
  const out: Record<string, string[]> = {};
  for (const r of rows as Array<{ facet_key: string; facet_value: string }>) {
    const k = String(r.facet_key);
    const v = String(r.facet_value);
    if (isFacetMissingSentinel(v)) continue;
    if (!out[k]) out[k] = [];
    out[k].push(v);
  }
  return out;
}

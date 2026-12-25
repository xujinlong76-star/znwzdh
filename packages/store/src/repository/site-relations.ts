import type { Repository } from "../repository.ts";
import { randomUUID } from "node:crypto";
import { containsLike } from "../sql-like.ts";
import {
  CONTROLLED_RELATION_TYPES,
  normalizeSiteRelation,
  type SiteRelation,
} from "@navhub/core";
import type { MatchedSiteRelation, SiteKnowledgeGraph } from "./records.ts";
import { normalizeCreatedAt, rowToSiteRelation } from "./dialect.ts";

/**
 * 站点实体关系簇：关系边写入、详情/平铺读取、局部知识图谱与按查询词匹配。
 *
 * 自 sites.ts 抽出（file-freeze-guard 冻结上限），行为与签名不变；
 * sites.ts 转出这五个函数，repository.ts 门面口径不变。
 */

/**
 * 覆盖保存站点的实体关系边（Site Relations），自动解析 targetSiteId
 */
export async function setSiteRelations(
  repo: Repository,
  siteId: string,
  relations: SiteRelation[]
): Promise<void> {
  await repo.withTransaction(async () => {
    await repo.run("DELETE FROM site_relations WHERE source_site_id = ?", [siteId]);
    const now = Date.now();
    for (const raw of relations) {
      const norm = normalizeSiteRelation(raw);
      if (!norm) continue;
      const id = norm.id ?? randomUUID();
      let targetSiteId = norm.targetSiteId ?? null;
      if (!targetSiteId) {
        const targetRows = await repo.raw(
          "SELECT id FROM sites WHERE url = ? AND deleted_at IS NULL LIMIT 1",
          [norm.targetUrl]
        );
        if (targetRows[0]) targetSiteId = String(targetRows[0].id);
      }
      await repo.run(
        `INSERT INTO site_relations (
           id, source_site_id, target_site_id, target_title, target_url, relation_type,
           is_free_or_open_source, note, confidence, created_at, updated_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [
          id,
          siteId,
          targetSiteId,
          norm.targetTitle,
          norm.targetUrl,
          norm.relationType,
          norm.isFreeOrOpenSource ? 1 : 0,
          norm.note ?? null,
          norm.confidence ?? 1.0,
          normalizeCreatedAt(norm.createdAt, now),
          now,
        ]
      );
    }
  });
}

/**
 * 邻居可见性选项（PR-B）：路由层按调用方能否看未发布站决定传谓词与否——
 * 能看（编辑面）不传、保留全量；不能看传公开可见谓词，未发布/停用邻居
 * 从 outgoing/incoming/all 一并过滤（total 由调用方按过滤后 all 重算）。
 * 外部关系行（无站内目标、targetUrl 不命中站内站点）保留。
 */
export interface RelationVisibilityOptions {
  isSiteVisible?: ((site: { enabled: boolean; status: string }) => boolean) | undefined;
}

/**
 * 获取站点的完整关联详情（含出边、入边及对称反向推导）
 */
export async function getDetailedSiteRelations(
  repo: Repository,
  siteId: string,
  options?: RelationVisibilityOptions
): Promise<{ outgoing: SiteRelation[]; incoming: SiteRelation[]; all: SiteRelation[] }> {
  const outRows = await repo.raw(
    "SELECT * FROM site_relations WHERE source_site_id = ? ORDER BY relation_type ASC, confidence DESC",
    [siteId]
  );
  const inRows = await repo.raw(
    "SELECT * FROM site_relations WHERE target_site_id = ? ORDER BY relation_type ASC, confidence DESC",
    [siteId]
  );

  let outgoing = outRows.map(rowToSiteRelation);
  let incoming = inRows.map(rowToSiteRelation);
  // 富化 targetSlug：详情页平替/生态内链走 /site/{slug}，不直拼 UUID。
  const slugTargetIds = [...new Set([...outgoing, ...incoming].map((r) => r.targetSiteId).filter((v): v is string => Boolean(v)))];
  if (slugTargetIds.length > 0) {
    const byId = await repo.getSitesByIds(slugTargetIds);
    for (const r of [...outgoing, ...incoming]) {
      if (r.targetSiteId) r.targetSlug = byId.get(r.targetSiteId)?.slug ?? null;
    }
  }

  // 如果关系表尚无数据，兜底从现有 site.relations 补齐
  if (outgoing.length === 0) {
    const site = await repo.getSite(siteId);
    if (site?.relations?.length) {
      outgoing = site.relations.map((r) => ({
        ...r,
        sourceSiteId: siteId,
      }));
    }
  }

  // PR-B 邻居过滤：谓词存在时批量查邻居状态（禁逐行查），未发布/停用/
  // 已删除邻居整行去掉——标题与 URL 都不下发。无 targetSiteId 的行再按
  // targetUrl 批量核站内站点（兜底 site.relations 可能没带 id），命中
  // 不可见站同样去掉，未命中才是真外部行、保留。
  const isSiteVisible = options?.isSiteVisible;
  if (isSiteVisible) {
    const neighborIds = [
      ...new Set([
        ...outgoing.map((r) => r.targetSiteId).filter((v): v is string => Boolean(v)),
        ...incoming.map((r) => r.sourceSiteId).filter((v): v is string => Boolean(v)),
      ]),
    ];
    const neighborById = neighborIds.length > 0 ? await repo.getSitesByIds(neighborIds) : new Map();
    const idVisible = (id: string | null | undefined): boolean => {
      if (!id) return true;
      const site = neighborById.get(id);
      return Boolean(site && isSiteVisible(site));
    };
    const urlOnly = outgoing.filter((r) => !r.targetSiteId && r.targetUrl);
    const invisibleUrls = new Set<string>();
    if (urlOnly.length > 0) {
      const urls = [...new Set(urlOnly.map((r) => r.targetUrl))];
      const rows = await repo.raw(
        `SELECT url, enabled, status FROM sites WHERE deleted_at IS NULL AND url IN (${urls.map(() => "?").join(",")})`,
        urls
      );
      for (const row of rows) {
        const site = { enabled: Boolean(row.enabled), status: String(row.status) };
        if (!isSiteVisible(site)) invisibleUrls.add(String(row.url));
      }
    }
    outgoing = outgoing.filter(
      (r) => idVisible(r.targetSiteId) && !invisibleUrls.has(r.targetUrl)
    );
    incoming = incoming.filter((r) => idVisible(r.sourceSiteId));
  }

  const seen = new Set<string>();
  const all: SiteRelation[] = [];

  for (const r of outgoing) {
    const key = `${r.relationType}:${r.targetUrl.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      all.push(r);
    }
  }

  for (const r of incoming) {
    const meta = CONTROLLED_RELATION_TYPES[r.relationType];
    // 对称关系（alternative, complementary, mirror, related），自然可作为反向关联呈现
    if (meta?.symmetric && r.sourceSiteId) {
      const sourceSite = await repo.getSite(r.sourceSiteId);
      if (sourceSite) {
        const key = `${r.relationType}:${sourceSite.url.toLowerCase()}`;
        if (!seen.has(key)) {
          seen.add(key);
          all.push({
            id: r.id ? `inv-${r.id}` : undefined,
            sourceSiteId: siteId,
            targetSiteId: sourceSite.id,
            targetSlug: sourceSite.slug ?? null,
            targetTitle: sourceSite.title,
            targetUrl: sourceSite.url,
            relationType: r.relationType,
            isFreeOrOpenSource: false,
            note: "互为同类平替",
            confidence: r.confidence,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
          });
        }
      }
    }
  }

  return { outgoing, incoming, all };
}

/**
 * 获取站点的全部关联集合（平铺，兼容原有 Site.relations 消费者）
 */
export async function getSiteRelations(
  repo: Repository,
  siteId: string
): Promise<SiteRelation[]> {
  const detailed = await getDetailedSiteRelations(repo, siteId);
  return detailed.all;
}

/**
 * 获取以目标站点为中心的局部知识图谱（Ego-Graph，供 /graph 与可视化组件渲染）
 */
export async function getSiteKnowledgeGraph(
  repo: Repository,
  siteId: string,
  maxNeighbors = 15,
  options?: RelationVisibilityOptions
): Promise<SiteKnowledgeGraph | null> {
  const center = await repo.getSite(siteId);
  if (!center) return null;

  const centerCat = center.categoryId ? await repo.getCategory(center.categoryId) : null;
  // 过滤在 store 层、slice(maxNeighbors) 之前（PR-B）：路由层后过滤会 underfill。
  const detailed = await getDetailedSiteRelations(repo, siteId, options);

  const nodesMap = new Map<string, SiteKnowledgeGraph["nodes"][number]>();
  nodesMap.set(center.id, {
    id: center.id,
    title: center.title,
    url: center.url,
    iconKey: center.iconKey ?? null,
    categoryId: center.categoryId,
    categoryTitle: centerCat?.title,
    isCenter: true,
  });

  const edges: SiteKnowledgeGraph["edges"] = [];
  const seenEdges = new Set<string>();

  const slice = detailed.all.slice(0, maxNeighbors);
  // 批量取邻居与类目，避免「每个邻居 2 次串行查询」的 N+1（最多 15×2 = 30 次往返）。
  const targetIds = [...new Set(slice.map((r) => r.targetSiteId).filter((v): v is string => Boolean(v)))];
  const targetSites = await repo.getSitesByIds(targetIds);
  const categoryTitles = new Map((await repo.listCategories()).map((c) => [c.id, c.title] as const));
  for (const rel of slice) {
    const meta = CONTROLLED_RELATION_TYPES[rel.relationType] ?? CONTROLLED_RELATION_TYPES.related;
    const targetId = rel.targetSiteId ?? `ext-${Buffer.from(rel.targetUrl).toString("base64url").slice(0, 12)}`;
    if (!nodesMap.has(targetId)) {
      let catTitle: string | undefined;
      let iconKey: string | null = null;
      if (rel.targetSiteId) {
        const targetSite = targetSites.get(rel.targetSiteId);
        if (targetSite) {
          iconKey = targetSite.iconKey ?? null;
          if (targetSite.categoryId) catTitle = categoryTitles.get(targetSite.categoryId);
        }
      }
      nodesMap.set(targetId, {
        id: targetId,
        title: rel.targetTitle,
        url: rel.targetUrl,
        iconKey,
        categoryTitle: catTitle,
        isCenter: false,
      });
    }

    const edgeKey = `${center.id}->${targetId}:${rel.relationType}`;
    if (!seenEdges.has(edgeKey)) {
      seenEdges.add(edgeKey);
      edges.push({
        source: center.id,
        target: targetId,
        relationType: rel.relationType,
        labelZh: meta.labelZh,
        symmetric: meta.symmetric,
        note: rel.note,
      });
    }
  }

  return {
    centerSiteId: center.id,
    nodes: [...nodesMap.values()],
    edges,
  };
}

/**
 * 根据查询词智能匹配实体关系（如用户搜索 "figma"，召回作为其对标开源平替的站点 "Penpot"）
 */
export async function findRelationsByQuery(
  repo: Repository,
  query: string,
  limit = 5
): Promise<MatchedSiteRelation[]> {
  const norm = query.trim().toLowerCase();
  // U-85：长度 1 时仅限 CJK 单字走 relation，与 apps/api/src/routes/search.ts
  // 的调用侧护栏成对出现，两处必须同改，单改一处对单字查询无效。单拉丁字母 /
  // 数字 / 符号（如 'e'）对 target_url 做 LIKE '%e%' 会全表命中、返回无关
  // alternative，比无结果更伤信任。长度 ≥2 行为不变；'%' / '_' 仍经
  // containsLike 转义，不会命中全表。
  if (!norm || (norm.length < 2 && !/[\u4e00-\u9fff]/.test(norm))) return [];
  const pattern = containsLike(norm);

  // 形状：从 site_relations 出发扫（真库只有 33 行），再用 EXISTS 逐行判来源站点未删除。
  // 此前写成 `site_relations JOIN sites` + WHERE s.deleted_at IS NULL：优化器会拿
  // sites_patrol_idx(deleted_at) 当驱动表，把 4807 个存活站点逐个回查 site_relations，
  // 只为在一张 33 行的表里找 LIKE 命中——实测 18–22ms/次，全浪费在 4807 次索引探测上。
  // 改成「小表驱动 + EXISTS(PK 探测)」后 0.2–0.6ms/次（同一批查询词，全量命中集逐行比对一致）。
  // 末尾补 sr.id 兜底排序：confidence 大量并列（真库 33 行里 31 行命中 %o% 且 confidence 全等），
  // 原来的并列顺序由执行计划决定，换计划会换掉「取哪 3 条」；固定 tiebreak 让结果稳定、可缓存。
  const rows = await repo.raw(
    `SELECT sr.*
       FROM site_relations sr
      WHERE (lower(sr.target_title) LIKE ? ESCAPE '!' OR lower(sr.target_url) LIKE ? ESCAPE '!')
        AND EXISTS (SELECT 1 FROM sites s WHERE s.id = sr.source_site_id AND s.deleted_at IS NULL)
      ORDER BY (CASE WHEN sr.relation_type = 'alternative' THEN 1 ELSE 2 END) ASC,
               sr.confidence DESC,
               sr.id ASC
      LIMIT ?`,
    [pattern, pattern, limit]
  );

  const out: MatchedSiteRelation[] = [];
  const siteIds = [...new Set(rows.map((r) => String(r.source_site_id)))];
  const sitesMap = await repo.getSitesByIds(siteIds);

  for (const r of rows) {
    const rel = rowToSiteRelation(r);
    if (!rel.sourceSiteId) continue;
    const sourceSite = sitesMap.get(rel.sourceSiteId) ?? null;
    if (!sourceSite || !sourceSite.enabled) continue;
    out.push({
      ...rel,
      sourceSite,
    });
  }
  return out;
}


/** 巡检含所有启用状态；SEO 仅 active。两者不是同一分母，禁止混称“活跃数”。 */
export const SITE_AUDIT_SCOPES = Object.freeze({
  patrol: 'deleted_at IS NULL AND enabled = 1',
  seo: "deleted_at IS NULL AND enabled = 1 AND status = 'active'",
})

export function sitePopulation(db) {
  const byStatus = Object.fromEntries(db.prepare(`SELECT status, COUNT(*) AS n FROM sites
    WHERE ${SITE_AUDIT_SCOPES.patrol} GROUP BY status ORDER BY status`).all().map(row => [row.status, Number(row.n)]))
  return {
    patrolEligible: Object.values(byStatus).reduce((total, n) => total + n, 0),
    seoEligible: byStatus.active ?? 0,
    byStatus,
  }
}

/** 清单只量事实，不生成描述；同一连接/事务快照保证分母与明细一致。 */
export function readSiteQuality(db) {
  const indexable = `SELECT id FROM sites WHERE ${SITE_AUDIT_SCOPES.seo}`
  return {
    population: sitePopulation(db),
    sites: {
      shortDescription: db.prepare(`SELECT id, title, length(trim(coalesce(description,''))) AS characters
        FROM sites WHERE ${SITE_AUDIT_SCOPES.seo} AND length(trim(coalesce(description,''))) < 40 ORDER BY id`).all(),
      noTags: db.prepare(`SELECT id, title FROM sites WHERE ${SITE_AUDIT_SCOPES.seo}
        AND NOT EXISTS (SELECT 1 FROM site_tags st WHERE st.site_id = sites.id) ORDER BY id`).all(),
    },
    tags: {
      missingDescription: db.prepare("SELECT id, slug FROM tags WHERE length(trim(coalesce(description,''))) = 0 ORDER BY id").all(),
      withoutIndexableSites: db.prepare(`SELECT id, slug FROM tags WHERE NOT EXISTS
        (SELECT 1 FROM site_tags st WHERE st.tag_id = tags.id AND st.site_id IN (${indexable})) ORDER BY id`).all(),
    },
  }
}

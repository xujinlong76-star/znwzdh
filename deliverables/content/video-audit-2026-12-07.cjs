#!/usr/bin/env node
/**
 * 视频栏目内容盘点（2026-12-07）只读审计脚本。
 * 约束：navhub.db 以 node:sqlite readOnly 打开；本脚本不做任何写库操作。
 * 用途：复现《视频盘点-2026-12-07.md》中的条数、分类、合集空置/重复统计。
 */
'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = 'data/navhub.db';
const BASELINE_PATHS = [
  'apps/web-overlay/src/navsphere/content/videos.json',
  'apps/web/src/navsphere/content/videos.json',
];

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}

function collectBaseline() {
  const j = JSON.parse(fs.readFileSync(BASELINE_PATHS[0], 'utf8'));
  const items = [];
  for (const cat of j.navigationItems) {
    for (const it of cat.items || []) items.push({ catId: cat.id, cat: cat.title, subId: null, sub: null, ...it });
    for (const sub of cat.subCategories || []) {
      for (const it of sub.items || []) items.push({ catId: cat.id, cat: cat.title, subId: sub.id, sub: sub.title, ...it });
    }
  }
  return { json: j, items };
}

function normalizeUrl(raw) {
  try {
    const u = new URL(raw);
    u.hash = '';
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
    if (u.hostname === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean).pop();
      u.hostname = 'youtube.com';
      u.pathname = '/watch';
      u.searchParams.set('v', id);
    }
    const drop = new Set([
      'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
      'spm_id_from', 'vd_source', 'share_source', 'share_medium', 'share_plat',
      'share_session_id', 'share_tag', 'timestamp', 'unique_k', 'from', 't', 'si', 'feature',
    ]);
    for (const k of [...u.searchParams.keys()]) if (drop.has(k)) u.searchParams.delete(k);
    u.searchParams.sort();
    return u.toString().replace(/\/$/, '');
  } catch {
    return raw;
  }
}

function groupCounts(rows, keyFn, predicate = () => true) {
  const map = new Map();
  for (const row of rows) {
    if (!predicate(row)) continue;
    const key = keyFn(row);
    const arr = map.get(key) || [];
    arr.push(row);
    map.set(key, arr);
  }
  const groups = [...map.values()].filter((arr) => arr.length > 1);
  return {
    groups: groups.length,
    rows: groups.reduce((n, arr) => n + arr.length, 0),
    excess: groups.reduce((n, arr) => n + arr.length - 1, 0),
    detail: groups,
  };
}

const baseline = collectBaseline();
const db = new DatabaseSync(DB_PATH, { readOnly: true });

const auditLogPath = 'deliverables/content/video-audit-2026-12-07.log';
const auditLines = [];
const originalConsoleLog = console.log.bind(console);
console.log = (...args) => {
  const line = args.join(' ');
  auditLines.push(line);
  originalConsoleLog(line);
};

function q(label, sql, params = []) {
  const rows = db.prepare(sql).all(...params);
  console.log(`\nSQL[${label}] ${sql}`);
  console.log(`ROWS[${label}]=${rows.length}`);
  console.log(`DATA[${label}]=${JSON.stringify(rows)}`);
  return rows;
}

console.log('=== META ===');
console.log(`NOW=${new Date().toISOString()}`);
console.log(`DB=${DB_PATH} DB_BYTES=${fs.statSync(DB_PATH).size} DB_MTIME=${fs.statSync(DB_PATH).mtime.toISOString()}`);
const hashes = BASELINE_PATHS.map((p) => ({ path: p, sha256: sha256(p), bytes: fs.statSync(p).size }));
console.log(`BASELINE_FILES=${JSON.stringify(hashes)}`);

console.log('\n=== BASELINE videos.json ===');
console.log(`CATEGORIES=${baseline.json.navigationItems.length}`);
console.log(`SUBCATEGORIES=${baseline.json.navigationItems.reduce((n, c) => n + (c.subCategories || []).length, 0)}`);
console.log(`ITEMS=${baseline.items.length}`);
console.log(`ENABLED=${baseline.items.filter((x) => x.enabled === true).length} DISABLED=${baseline.items.filter((x) => x.enabled === false).length} ENABLED_OTHER=${baseline.items.filter((x) => typeof x.enabled !== 'boolean').length}`);
const baseHref = groupCounts(baseline.items, (x) => x.href);
const baseId = groupCounts(baseline.items, (x) => x.id);
const baseTitle = groupCounts(baseline.items, (x) => x.title);
const baseNorm = groupCounts(baseline.items, (x) => normalizeUrl(x.href));
console.log(`DUP_HREF groups=${baseHref.groups} rows=${baseHref.rows} excess=${baseHref.excess}`);
console.log(`DUP_ID groups=${baseId.groups} rows=${baseId.rows} excess=${baseId.excess}`);
console.log(`DUP_NORMALIZED_HREF groups=${baseNorm.groups} rows=${baseNorm.rows} excess=${baseNorm.excess}`);
console.log(`DUP_TITLE groups=${baseTitle.groups} rows=${baseTitle.rows} excess=${baseTitle.excess}`);
console.log(`DUP_TITLE_DETAIL=${JSON.stringify(baseTitle.detail.map((arr) => arr.map((x) => ({ cat: x.cat, sub: x.sub, id: x.id, href: x.href }))))}`);
console.log(`CATEGORY_COUNTS=${JSON.stringify(baseline.json.navigationItems.map((c) => ({ id: c.id, title: c.title, items: (c.items || []).length + (c.subCategories || []).reduce((n, s) => n + (s.items || []).length, 0) })))}`);
console.log(`PLATFORMS=${JSON.stringify([...baseline.items.reduce((m, x) => { let h = '?'; try { h = new URL(x.href).hostname.replace(/^www\./, ''); } catch {} m.set(h, (m.get(h) || 0) + 1); return m; }, new Map())].sort((a, b) => b[1] - a[1]))}`);

console.log('\n=== DATABASE video_items / video_categories / collections ===');
const totals = q('TOTALS', `SELECT
  (SELECT COUNT(*) FROM video_items) AS video_items,
  (SELECT COUNT(*) FROM video_categories) AS video_categories,
  (SELECT COUNT(*) FROM collections) AS collections,
  (SELECT COUNT(*) FROM collection_items) AS collection_items,
  (SELECT COUNT(*) FROM video_replacements) AS video_replacements`);
console.log('TOTALS_ROW_COUNT=' + totals.length);

q('VIDEO_STATUS', 'SELECT COUNT(*) AS total, SUM(enabled=1) AS enabled, SUM(enabled=0) AS disabled FROM video_items');
q('CATEGORY_STATUS', 'SELECT COUNT(*) AS total, SUM(enabled=1) AS enabled, SUM(enabled=0) AS disabled FROM video_categories');
q('CATEGORY_COUNTS', 'SELECT vc.id, vc.title, vc.enabled, COUNT(vi.id) AS n FROM video_categories vc LEFT JOIN video_items vi ON vi.category_id=vc.id GROUP BY vc.id,vc.title,vc.enabled ORDER BY n ASC, vc.id');
q('ORPHAN_VIDEOS', 'SELECT COUNT(*) AS n FROM video_items vi LEFT JOIN video_categories vc ON vc.id=vi.category_id WHERE vc.id IS NULL');
q('DUP_VIDEO_HREF', 'SELECT COUNT(*) AS dup_groups, SUM(n) AS rows_in_groups, SUM(n-1) AS excess_rows FROM (SELECT href, COUNT(*) AS n FROM video_items GROUP BY href HAVING COUNT(*)>1)');
q('DUP_VIDEO_EXTERNAL_ID', "SELECT COUNT(*) AS dup_groups, SUM(n) AS rows_in_groups, SUM(n-1) AS excess_rows FROM (SELECT external_id, COUNT(*) AS n FROM video_items WHERE external_id IS NOT NULL AND external_id<>'' GROUP BY external_id HAVING COUNT(*)>1)");
q('DUP_VIDEO_TITLE', 'SELECT COUNT(*) AS dup_groups, SUM(n) AS rows_in_groups, SUM(n-1) AS excess_rows FROM (SELECT title, COUNT(*) AS n FROM video_items GROUP BY title HAVING COUNT(*)>1)');
q('PLATFORM', "SELECT COALESCE(platform,'(null)') AS platform, COUNT(*) AS n FROM video_items GROUP BY platform ORDER BY n DESC");
q('SOURCE_TYPE', "SELECT COALESCE(source_type,'(null)') AS source_type, COUNT(*) AS n FROM video_items GROUP BY source_type ORDER BY n DESC");
q('HEALTH', "SELECT COALESCE(health_status,'(null)') AS health_status, COUNT(*) AS n FROM video_items GROUP BY health_status ORDER BY n DESC");
q('FIELD_COVERAGE', `SELECT COUNT(*) AS total, SUM(duration_sec IS NOT NULL) AS duration, SUM(published_at IS NOT NULL AND published_at <> '') AS published, SUM(quality_score IS NOT NULL) AS quality, SUM(freshness_score IS NOT NULL) AS freshness FROM video_items`);

const dbItems = db.prepare('SELECT id, category_id, title, href, external_id, platform, health_status FROM video_items').all();
const dbHref = groupCounts(dbItems, (x) => x.href);
const dbNorm = groupCounts(dbItems, (x) => normalizeUrl(x.href));
console.log(`\nDB_DISTINCT_HREF=${new Set(dbItems.map((x) => x.href)).size}`);
console.log(`DB_DISTINCT_NORMALIZED_HREF=${new Set(dbItems.map((x) => normalizeUrl(x.href))).size}`);
console.log(`DB_DUP_HREF groups=${dbHref.groups} rows=${dbHref.rows} excess=${dbHref.excess}`);
console.log(`DB_DUP_NORMALIZED_HREF groups=${dbNorm.groups} rows=${dbNorm.rows} excess=${dbNorm.excess}`);

const dbHrefSet = new Set(dbItems.map((x) => normalizeUrl(x.href)));
const baseNormSet = new Set(baseline.items.map((x) => normalizeUrl(x.href)));
const overlap = [...baseNormSet].filter((h) => dbHrefSet.has(h)).length;
const baselineOnly = baseline.items.filter((x) => !dbHrefSet.has(normalizeUrl(x.href)));
console.log(`BASELINE_ONLY_DETAIL=${JSON.stringify(baselineOnly.map((x) => ({ cat: x.cat, sub: x.sub, id: x.id, href: x.href })))}`);
console.log(`OVERLAP_NORMALIZED=${overlap}`);
console.log(`BASELINE_ONLY=${baseNormSet.size - overlap}`);
console.log(`DB_ONLY=${dbHrefSet.size - overlap}`);
console.log(`OVERLAP_RAW_EXACT=${baseline.items.filter((x) => dbItems.some((r) => r.href === x.href)).length}`);

const catBase = new Map();
for (const x of baseline.items) catBase.set(x.catId, (catBase.get(x.catId) || 0) + 1);
const catDb = new Map();
for (const x of dbItems) catDb.set(x.category_id, (catDb.get(x.category_id) || 0) + 1);
console.log(`CAT_COMPARE=${JSON.stringify([...new Set([...catBase.keys(), ...catDb.keys()])].map((id) => ({ id, baseline: catBase.get(id) || 0, db: catDb.get(id) || 0, delta: (catDb.get(id) || 0) - (catBase.get(id) || 0) })))}`);

console.log('\n=== collections ===');
q('COLLECTION_STATUS', 'SELECT COUNT(*) AS total, SUM(enabled=1) AS enabled, SUM(enabled=0) AS disabled FROM collections');
q('EMPTY_COLLECTIONS', 'SELECT c.id,c.slug,c.title,COUNT(ci.site_id) AS n FROM collections c LEFT JOIN collection_items ci ON ci.collection_id=c.id GROUP BY c.id,c.slug,c.title HAVING COUNT(ci.site_id)=0');
q('DUP_COLLECTION_SLUG', 'SELECT slug, COUNT(*) AS n FROM collections GROUP BY slug HAVING COUNT(*)>1');
q('DUP_COLLECTION_TITLE', 'SELECT title, COUNT(*) AS n FROM collections GROUP BY title HAVING COUNT(*)>1');
q('DUP_COLLECTION_MEMBERSHIP', 'SELECT collection_id, site_id, COUNT(*) AS n FROM collection_items GROUP BY collection_id,site_id HAVING COUNT(*)>1');
q('COLLECTION_ITEM_INTEGRITY', 'SELECT COUNT(*) AS total, SUM(s.id IS NULL) AS missing_site, SUM(s.id IS NOT NULL AND s.deleted_at IS NOT NULL) AS soft_deleted, SUM(s.id IS NOT NULL AND s.deleted_at IS NULL AND s.enabled=0) AS disabled FROM collection_items ci LEFT JOIN sites s ON s.id=ci.site_id');
q('COLLECTION_DISTINCT_SITES', 'SELECT COUNT(*) AS total, COUNT(DISTINCT site_id) AS distinct_sites FROM collection_items');
q('HEALTH_BY_CATEGORY', "SELECT vc.id, vc.title, SUM(vi.health_status='healthy') AS healthy, SUM(vi.health_status='broken') AS broken, SUM(vi.health_status='unverified') AS unverified, COUNT(*) AS total FROM video_items vi JOIN video_categories vc ON vc.id=vi.category_id GROUP BY vc.id ORDER BY broken DESC, vc.id");
q('COLLECTION_COUNTS', 'SELECT c.slug,c.title,c.kind,c.enabled,COUNT(ci.site_id) AS items,SUM(CASE WHEN s.id IS NOT NULL AND s.deleted_at IS NULL THEN 1 ELSE 0 END) AS live,SUM(CASE WHEN s.id IS NULL OR s.deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS dead FROM collections c LEFT JOIN collection_items ci ON ci.collection_id=c.id LEFT JOIN sites s ON s.id=ci.site_id GROUP BY c.id ORDER BY c.sort');
q('COLLECTION_REPEATED_SITES', 'SELECT COUNT(*) AS sites_in_multiple FROM (SELECT site_id FROM collection_items GROUP BY site_id HAVING COUNT(DISTINCT collection_id)>1)');
q('COLLECTION_SHARED_PAIRS', 'SELECT COUNT(*) AS shared_pairs FROM (SELECT a.collection_id,b.collection_id FROM collection_items a JOIN collection_items b ON a.site_id=b.site_id AND a.collection_id<b.collection_id GROUP BY a.collection_id,b.collection_id)');
q('COLLECTION_DEAD_ITEMS', 'SELECT c.slug, c.title AS collection_title, s.title AS site_title, s.url, s.deleted_at FROM collection_items ci JOIN collections c ON c.id=ci.collection_id LEFT JOIN sites s ON s.id=ci.site_id WHERE s.id IS NULL OR s.deleted_at IS NOT NULL ORDER BY c.slug,ci.sort');

db.close();
const doneLine = '\n=== DONE ===';
console.log(doneLine);
const finalMsg = `AUDIT_LOG=${auditLogPath}`;
auditLines.push(finalMsg);
originalConsoleLog(finalMsg);
fs.writeFileSync(auditLogPath, auditLines.join('\n') + '\n', 'utf8');

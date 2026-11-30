import { expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const require = createRequire(import.meta.url)
const Database = require(require.resolve('better-sqlite3', { paths: [resolve('packages/store')] }))

it('同一数据库显式区分巡检分母与 SEO 可收录分母，不把 pending 算成 active', async () => {
  const { readSiteQuality } = await import('./lib/site-audit-data.mjs')
  const db = new Database(':memory:')
  try {
    db.exec(`CREATE TABLE sites (id TEXT, title TEXT, description TEXT, status TEXT, enabled INTEGER, deleted_at INTEGER);
      CREATE TABLE tags (id TEXT, slug TEXT, description TEXT);
      CREATE TABLE site_tags (site_id TEXT, tag_id TEXT);
      INSERT INTO sites VALUES
      ('a','active','简短','active',1,NULL), ('b','broken','','broken',1,NULL),
      ('p','pending','','pending',1,NULL), ('d','disabled','','active',0,NULL),
      ('x','deleted','','active',1,1);
      INSERT INTO tags VALUES ('t','topic',''), ('u','unused','有描述');
      INSERT INTO site_tags VALUES ('a','t'),('x','u');`)
    const report = readSiteQuality(db)
    expect(report.population).toEqual({ patrolEligible: 3, seoEligible: 1, byStatus: { active: 1, broken: 1, pending: 1 } })
    expect(report.sites.shortDescription.map((site: { id: string }) => site.id)).toEqual(['a'])
    expect(report.sites.noTags).toEqual([])
    expect(report.tags.missingDescription.map((tag: { id: string }) => tag.id)).toEqual(['t'])
    expect(report.tags.withoutIndexableSites.map((tag: { id: string }) => tag.id)).toEqual(['u'])
  } finally { db.close() }
})

it('CLI 将同一快照以 UTF-8 保存到指定证据文件，且不改原库', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'site-quality-cli-'))
  const dbPath = resolve(dir, 'test.db')
  const output = resolve(dir, 'quality.json')
  const db = new Database(dbPath)
  db.exec(`CREATE TABLE sites (id TEXT, title TEXT, description TEXT, status TEXT, enabled INTEGER, deleted_at INTEGER);
    CREATE TABLE tags (id TEXT, slug TEXT, description TEXT);
    CREATE TABLE site_tags (site_id TEXT, tag_id TEXT);
    INSERT INTO sites VALUES ('中文','中文站点','简介','active',1,NULL);`)
  db.close()
  writeFileSync(resolve(dir, 'SPEC-2026-01-01.md'), '# 草稿\n待评审', 'utf8')
  const before = readFileSync(dbPath)
  try {
    const result = spawnSync(process.execPath, ['scripts/site-quality-audit.mjs', `--db=${dbPath}`, `--specs=${dir}`, `--output=${output}`], { encoding: 'utf8' })
    expect(result.status, result.stderr).toBe(0)
    const report = JSON.parse(readFileSync(output, 'utf8'))
    expect(report).toEqual(JSON.parse(result.stdout))
    expect(report.sites.shortDescription).toEqual([{ id: '中文', title: '中文站点', characters: 2 }])
    expect(report.draftReview).toEqual([expect.objectContaining({ file: 'SPEC-2026-01-01.md' })])
    expect(readFileSync(dbPath)).toEqual(before)
    const unsafe = spawnSync(process.execPath, ['scripts/site-quality-audit.mjs', `--db=${dbPath}`, `--specs=${dir}`, `--output=${dbPath}`], { encoding: 'utf8' })
    expect(unsafe.status).not.toBe(0)
    expect(readFileSync(dbPath)).toEqual(before)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

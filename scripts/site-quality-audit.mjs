#!/usr/bin/env node
import { createRequire } from 'node:module'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { SITE_AUDIT_SCOPES, readSiteQuality } from './lib/site-audit-data.mjs'

const args = process.argv.slice(2)
const value = (name, fallback) => args.find(arg => arg.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback
const root = process.cwd()
const dbPath = resolve(value('--db', 'data/navhub.db'))
const specsPath = resolve(value('--specs', 'docs/specs'))
const now = Date.now()
const require = createRequire(import.meta.url)
const Database = require(require.resolve('better-sqlite3', { paths: [resolve(root, 'packages/store')] }))
const db = new Database(dbPath, { readonly: true, fileMustExist: true })
try {
  const quality = db.transaction(() => readSiteQuality(db))()
  const draftReview = readdirSync(specsPath, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
    .flatMap(entry => {
      const text = readFileSync(join(specsPath, entry.name), 'utf8')
      const date = entry.name.match(/20\d{2}-\d{2}-\d{2}/)?.[0]
      if (!date || !/草稿|待评审|待批准|待审批|待确认/.test(text.slice(0, 1800))) return []
      const ageDays = Math.floor((now - Date.parse(`${date}T00:00:00Z`)) / 86_400_000)
      return ageDays >= 30 ? [{ file: entry.name, dateInFilename: date, ageDays, action: '人工核对当前状态；不自动删除或判定失效' }] : []
    })
  const json = JSON.stringify({
    schemaVersion: 1, measuredAt: new Date(now).toISOString(), source: { db: dbPath, specs: specsPath },
    definitions: { ...SITE_AUDIT_SCOPES, shortDescription: '<40 Unicode characters after trim', staleDraft: '文件名日期距测量日 ≥30 天，且文首含待审批/草稿标记；不代表最后活动时间' },
    ...quality, draftReview,
    summary: {
      shortSiteDescriptions: quality.sites.shortDescription.length, sitesWithoutTags: quality.sites.noTags.length,
      tagsWithoutDescriptions: quality.tags.missingDescription.length, tagsWithoutIndexableSites: quality.tags.withoutIndexableSites.length,
      draftsToReview: draftReview.length,
    },
  }, null, 2)
  // 证据只新建，不覆盖已有文件（尤其不能把 --output 误指向源数据库）。
  const output = value('--output', '')
  if (output) writeFileSync(resolve(output), json + '\n', { encoding: 'utf8', flag: 'wx' })
  console.log(json)
} finally { db.close() }

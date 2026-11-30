import { afterAll, beforeAll, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, type Db } from '../src/driver.ts'
import { Repository } from '../src/repository.ts'

let db: Db
let repo: Repository
let dir: string
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'navhub-patrol-priority-'))
  db = await openDb({ dialect: 'sqlite', sqlitePath: join(dir, 'test.db') })
  repo = new Repository(db)
  const now = Date.now()
  const insert = db.sqlite!.prepare(`INSERT INTO sites
    (id,url,title,category_id,status,enabled,featured,visit_count,last_checked_at,created_at,updated_at)
    VALUES (?,?,'fixture',?,?,1,?,?,?,?,?)`)
  for (const [id, category, status, featured, visits, checked, age] of [
    ['old-unknown', 'covered', 'active', 0, 0, null, 90],
    ['visible', 'covered', 'active', 1, 0, null, 1],
    ['popular', 'covered', 'active', 0, 30, null, 1],
    ['category-first', 'uncovered', 'active', 0, 0, null, 1],
    ['very-overdue', 'covered', 'active', 0, 0, now - 30 * 86_400_000, 90],
    ['broken-recheck', 'covered', 'broken', 0, 0, now - 10 * 86_400_000, 90],
    ['fresh-visible', 'covered', 'active', 1, 100, now - 86_400_000, 90],
  ] as const) insert.run(id, `https://${id}.example`, category, status, featured, visits, checked, now - age * 86_400_000, now)
})
afterAll(async () => { await db?.close(); if (dir) rmSync(dir, { recursive: true, force: true }) })

it('补探先覆盖推荐/热门，再覆盖整类目从未探测的站点，最后按年龄补齐', async () => {
  expect((await repo.listUncheckedSites(4)).map(site => site.id)).toEqual([
    'visible', 'popular', 'category-first', 'old-unknown',
  ])
})

it('复核优先逾期站点，broken 在同一逾期层先复查，新鲜热门不抢逾期配额', async () => {
  expect((await repo.listStalestCheckedSites(3)).map(site => site.id)).toEqual([
    'broken-recheck', 'very-overdue', 'fresh-visible',
  ])
})

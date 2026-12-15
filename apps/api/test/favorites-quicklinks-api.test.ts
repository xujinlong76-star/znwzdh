/**
 * Quicklinks 对在收藏单条写路径（apps/api/src/routes/favorites.ts）的行为：
 *  POST /api/favorites、PATCH /api/favorites/:siteId、
 *  POST /api/me/favorites/trash/:siteId/restore。
 *
 * 钉死（与批量同步的「非法对收敛双 null」不同，单条写是严格口径）：
 *  - POST 合法对落库且前缀归一（!GH → gh），列表回读带对；
 *  - POST 半对 / 模板无 {q} → 400 并说明原因，且不落库；
 *  - POST 合法对但站点不存在 → 404「站点不存在」；
 *  - PATCH 两侧都传但组合非法 → 400，原对不变；
 *  - PATCH 只传一侧 → 局部结算（未传侧取现值）；任一侧 null → 整对清除；
 *  - PATCH 空体 → 400，文案点名 quickPrefix/templateUrl 也是可改字段；
 *  - 回收站恢复保留 quicklink 对；原夹被删时 folderLost=true 且对不丢。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildServer } from '../src/server.ts'
import { createContext, type AppContext } from '../src/context.ts'
import { loadConfig } from '../src/config.ts'
import { signIdentity } from '../src/identity-signature.ts'

const SECRET = 'test-secret-please-rotate'
const USER = 'github:u-quicklinks-api'

const base = {
  mode: 'lite' as const,
  embedding: {
    model: 'Xenova/bge-small-zh-v1.5',
    endpoint: 'https://hf-mirror.com',
    dtype: 'q8',
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: 'https://api.deepseek.com', apiKey: null, model: 'deepseek-chat', timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: 'NavHubTest/0.1' },
  corsOrigins: ['*'],
}

const TEMPLATE = 'https://github.com/search?q={q}'

let dir: string
let ctx: AppContext
let app: Awaited<ReturnType<typeof buildServer>>
let catId = ''

const headers = {
  'x-navhub-user-id': USER,
  'x-navhub-identity-signature': signIdentity(SECRET, USER),
}

type FavoriteBody = {
  siteId: string
  folderId: string | null
  quickPrefix: string | null
  templateUrl: string | null
}

async function makeSite(url: string): Promise<string> {
  const site = await ctx.repo.createSite({ url, title: '站 ' + url, categoryId: catId })
  return site.id
}

async function listFavorites(): Promise<FavoriteBody[]> {
  const res = await app.inject({ method: 'GET', url: '/api/favorites', headers })
  expect(res.statusCode).toBe(200)
  return (res.json() as { items: FavoriteBody[] }).items
}

async function favoriteOf(siteId: string): Promise<FavoriteBody | undefined> {
  return (await listFavorites()).find((f) => f.siteId === siteId)
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'navhub-quicklinks-'))
  ctx = await createContext(
    loadConfig({ ...base, sqlitePath: join(dir, 'quicklinks.db'), identitySecret: SECRET, identitySignatureStrict: false /* R05 收尾（2026-12-05）：STRICT 默认已改为 true；本文件用 v1 签名，显式钉在兼容窗口。 */ }),
  )
  app = await buildServer(ctx)
  await app.ready()
  catId = (await ctx.repo.createCategory({ title: 'Quicklinks 测试' })).id
})

afterAll(async () => {
  await app.close()
  await ctx.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('POST /api/favorites：quicklink 对严格校验', () => {
  it('合法对落库：!GH 归一为 gh，列表回读带完整对', async () => {
    const siteId = await makeSite('https://ql-post-ok.example.com')
    const res = await app.inject({
      method: 'POST',
      url: '/api/favorites',
      headers,
      payload: { siteId, quickPrefix: '!GH', templateUrl: TEMPLATE },
    })
    expect(res.statusCode).toBe(201)
    const body = res.json() as { favorite: FavoriteBody; existed: boolean }
    expect(body.existed).toBe(false)
    expect(body.favorite.quickPrefix).toBe('gh')
    expect(body.favorite.templateUrl).toBe(TEMPLATE)

    const fav = await favoriteOf(siteId)
    expect(fav?.quickPrefix).toBe('gh')
    expect(fav?.templateUrl).toBe(TEMPLATE)
  })

  it('半对（只有前缀）→ 400 说明成对要求，且不落库', async () => {
    const siteId = await makeSite('https://ql-post-half.example.com')
    const res = await app.inject({
      method: 'POST',
      url: '/api/favorites',
      headers,
      payload: { siteId, quickPrefix: 'gh' },
    })
    expect(res.statusCode).toBe(400)
    expect(res.body).toContain('成对')
    expect(await favoriteOf(siteId)).toBeUndefined()
  })

  it('模板没有 {q} → 400，且不落库', async () => {
    const siteId = await makeSite('https://ql-post-noq.example.com')
    const res = await app.inject({
      method: 'POST',
      url: '/api/favorites',
      headers,
      payload: { siteId, quickPrefix: 'gh', templateUrl: 'https://github.com/search' },
    })
    expect(res.statusCode).toBe(400)
    expect(res.body).toContain('{q}')
    expect(await favoriteOf(siteId)).toBeUndefined()
  })

  it('合法对但站点不存在 → 404「站点不存在」', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/favorites',
      headers,
      payload: { siteId: 'site-does-not-exist', quickPrefix: 'gh', templateUrl: TEMPLATE },
    })
    expect(res.statusCode).toBe(404)
    expect(res.body).toContain('站点不存在')
  })
})

describe('PATCH /api/favorites/:siteId：quicklink 对局部结算', () => {
  async function seedFavorite(url: string): Promise<string> {
    const siteId = await makeSite(url)
    const res = await app.inject({
      method: 'POST',
      url: '/api/favorites',
      headers,
      payload: { siteId, quickPrefix: 'gh', templateUrl: TEMPLATE },
    })
    expect(res.statusCode).toBe(201)
    return siteId
  }

  it('两侧都传但组合非法（模板无 {q}）→ 400，原对不变', async () => {
    const siteId = await seedFavorite('https://ql-patch-bad.example.com')
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/favorites/${siteId}`,
      headers,
      payload: { quickPrefix: 'yt', templateUrl: 'https://www.youtube.com/results' },
    })
    expect(res.statusCode).toBe(400)
    expect(res.body).toContain('{q}')
    const fav = await favoriteOf(siteId)
    expect(fav?.quickPrefix).toBe('gh')
    expect(fav?.templateUrl).toBe(TEMPLATE)
  })

  it('只传 quickPrefix → 模板取现值，结算为新前缀 + 旧模板', async () => {
    const siteId = await seedFavorite('https://ql-patch-partial.example.com')
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/favorites/${siteId}`,
      headers,
      payload: { quickPrefix: 'hub' },
    })
    expect(res.statusCode).toBe(200)
    const fav = await favoriteOf(siteId)
    expect(fav?.quickPrefix).toBe('hub')
    expect(fav?.templateUrl).toBe(TEMPLATE)
  })

  it('templateUrl 传 null → 整对清除（单侧 null 结算为双 null）', async () => {
    const siteId = await seedFavorite('https://ql-patch-clear.example.com')
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/favorites/${siteId}`,
      headers,
      payload: { templateUrl: null },
    })
    expect(res.statusCode).toBe(200)
    const fav = await favoriteOf(siteId)
    expect(fav?.quickPrefix).toBeNull()
    expect(fav?.templateUrl).toBeNull()
  })

  it('两侧都传 null → 200 双 null（清除幂等）', async () => {
    const siteId = await seedFavorite('https://ql-patch-clear2.example.com')
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/favorites/${siteId}`,
      headers,
      payload: { quickPrefix: null, templateUrl: null },
    })
    expect(res.statusCode).toBe(200)
    const fav = await favoriteOf(siteId)
    expect(fav?.quickPrefix).toBeNull()
    expect(fav?.templateUrl).toBeNull()
  })

  it('空体 → 400，文案点名 quickPrefix/templateUrl 也是可改字段', async () => {
    const siteId = await seedFavorite('https://ql-patch-empty.example.com')
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/favorites/${siteId}`,
      headers,
      payload: {},
    })
    expect(res.statusCode).toBe(400)
    expect(res.body).toContain('quickPrefix')
  })

  it('收藏不存在 → 404「收藏不存在」（不误报成功也不落库）', async () => {
    const siteId = await makeSite('https://ql-patch-missing.example.com')
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/favorites/${siteId}`,
      headers,
      payload: { quickPrefix: 'gh', templateUrl: TEMPLATE },
    })
    expect(res.statusCode).toBe(404)
    expect(res.body).toContain('收藏不存在')
    expect(await favoriteOf(siteId)).toBeUndefined()
  })
})

describe('回收站恢复：quicklink 对随墓碑复活', () => {
  it('原夹还在：恢复后 folderLost=false，对与夹都回来', async () => {
    const folderRes = await app.inject({
      method: 'POST',
      url: '/api/favorites/folders',
      headers,
      payload: { name: 'QL 恢复夹' },
    })
    expect(folderRes.statusCode).toBe(201)
    const folderId = (folderRes.json() as { id: string }).id

    const siteId = await makeSite('https://ql-restore-ok.example.com')
    const add = await app.inject({
      method: 'POST',
      url: '/api/favorites',
      headers,
      payload: { siteId, folderId, quickPrefix: 'gh', templateUrl: TEMPLATE },
    })
    expect(add.statusCode).toBe(201)

    const del = await app.inject({ method: 'DELETE', url: `/api/favorites/${siteId}`, headers })
    expect(del.statusCode).toBe(200)

    const restore = await app.inject({
      method: 'POST',
      url: `/api/me/favorites/trash/${siteId}/restore`,
      headers,
    })
    expect(restore.statusCode).toBe(200)
    const body = restore.json() as { ok: boolean; favorite: FavoriteBody; folderLost: boolean }
    expect(body.folderLost).toBe(false)
    expect(body.favorite.folderId).toBe(folderId)
    expect(body.favorite.quickPrefix).toBe('gh')
    expect(body.favorite.templateUrl).toBe(TEMPLATE)
  })

  it('原夹被删：恢复后 folderLost=true 回未分组，quicklink 对不丢', async () => {
    const folderRes = await app.inject({
      method: 'POST',
      url: '/api/favorites/folders',
      headers,
      payload: { name: 'QL 将删夹' },
    })
    expect(folderRes.statusCode).toBe(201)
    const folderId = (folderRes.json() as { id: string }).id

    const siteId = await makeSite('https://ql-restore-lost.example.com')
    const add = await app.inject({
      method: 'POST',
      url: '/api/favorites',
      headers,
      payload: { siteId, folderId, quickPrefix: 'mdn', templateUrl: 'https://developer.mozilla.org/search?q={q}' },
    })
    expect(add.statusCode).toBe(201)

    const del = await app.inject({ method: 'DELETE', url: `/api/favorites/${siteId}`, headers })
    expect(del.statusCode).toBe(200)

    // 裸删夹行，不走 DELETE /folders——后者会先把墓碑 folder_id 置 NULL，
    // 恢复就走不到 folderLost 分支。裸删模拟「夹行没了、墓碑还指着它」
    // （与 favorites-trash-routes.test.ts 同口径）。
    await ctx.repo.run('DELETE FROM favorite_folders WHERE id = ?', [folderId])

    const restore = await app.inject({
      method: 'POST',
      url: `/api/me/favorites/trash/${siteId}/restore`,
      headers,
    })
    expect(restore.statusCode).toBe(200)
    const body = restore.json() as { ok: boolean; favorite: FavoriteBody; folderLost: boolean }
    expect(body.folderLost).toBe(true)
    expect(body.favorite.folderId).toBeNull()
    expect(body.favorite.quickPrefix).toBe('mdn')
    expect(body.favorite.templateUrl).toBe('https://developer.mozilla.org/search?q={q}')

    const fav = await favoriteOf(siteId)
    expect(fav?.quickPrefix).toBe('mdn')
  })
})

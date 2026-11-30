/**
 * 导航写接口的 zod 校验（W4-06）。
 *
 * 钉三件事：
 * 1. 白名单：未知键 / 缺必填字段 / 非法取值一律 400，且 commitFile 一次都不调；
 * 2. 透传：合法补丁只合入白名单字段，路由参数 id 压过 body 里的 id；
 * 3. 兼容：管理端现行调用形状（整包保存、reorder 自带的冗余 `itemId`）照常 200。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockVerifyAdmin } = vi.hoisted(() => ({
  // 返回类型写成 ok:true / ok:false 的联合：拒绝分支的用例要 mockResolvedValue({ ok: false, ... })。
  mockVerifyAdmin: vi.fn(
    async (): Promise<
      | { ok: true; githubToken: string }
      | { ok: false; error: string; status: number }
    > => ({ ok: true as const, githubToken: '' }),
  ),
}))
vi.mock('@/lib/auth', () => ({ verifyAdminSession: mockVerifyAdmin }))

const { mockCommitFile, mockGetFileContent } = vi.hoisted(() => ({
  mockCommitFile: vi.fn(async () => undefined),
  // 夹具是完整导航文档：解析值类型不要从空数组推断成 navigationItems: never[]。
  mockGetFileContent: vi.fn(async (): Promise<unknown> => ({ navigationItems: [] })),
}))
vi.mock('@/lib/github', () => ({
  commitFile: mockCommitFile,
  getFileContent: mockGetFileContent,
}))

import { PUT as putCategory } from '../src/app/api/navigation/[id]/route'
import { POST as postWhole, PUT as putWhole } from '../src/app/api/navigation/route'
import {
  DELETE as deleteItem,
  POST as postItem,
  PUT as putItem,
} from '../src/app/api/navigation/[id]/items/route'
import { POST as postReorder } from '../src/app/api/navigation/reorder/route'
import { DELETE as deleteSubCategory } from '../src/app/api/navigation/[id]/categories/route'
import { PUT as putExtension } from '../src/app/api/extension/[id]/route'
import { commitFile } from '@/lib/github'

function fixture() {
  return {
    navigationItems: [
      {
        id: 'cat-1',
        title: '类目一',
        items: [
          { id: 's-1', title: '站点一', href: 'https://example.com/1', enabled: true },
          { id: 's-2', title: '站点二', href: 'https://example.com/2', enabled: true },
        ],
        subCategories: [{ id: 'sub-1', title: '子类一', items: [] }],
      },
      { id: 'cat-2', title: '类目二', items: [], subCategories: [] },
    ],
  }
}

function req(url: string, method: string, body?: unknown) {
  return new Request(`http://127.0.0.1:3000${url}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function params(id: string) {
  return { params: Promise.resolve({ id }) }
}

function committedJson(): unknown {
  const call = vi.mocked(commitFile).mock.calls[0]
  expect(call, '应调过一次 commitFile').toBeTruthy()
  return JSON.parse(String(call?.[1]))
}

beforeEach(() => {
  mockVerifyAdmin.mockReset()
  mockVerifyAdmin.mockResolvedValue({ ok: true as const, githubToken: '' })
  mockCommitFile.mockClear()
  mockGetFileContent.mockReset()
  mockGetFileContent.mockResolvedValue(fixture())
})

afterEach(() => {
  vi.resetModules()
})

describe('[id] PUT：补丁白名单', () => {
  it('未知顶层键直接 400，且不写库', async () => {
    const res = await putCategory(req('/api/navigation/cat-1', 'PUT', { title: '新标题', sneaky: 1 }), params('cat-1'))
    expect(res.status).toBe(400)
    expect(((await res.json()) as { details?: string[] }).details?.join(' ')).toContain('sneaky')
    expect(commitFile).not.toHaveBeenCalled()
  })

  it('合法补丁合入白名单字段，id 仍以路由参数为准', async () => {
    const res = await putCategory(
      req('/api/navigation/cat-1', 'PUT', { id: 'hacked', title: '新标题', icon: 'Folder', enabled: false }),
      params('cat-1'),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { id: string; title: string; icon: string; enabled: boolean; items: unknown[] }
    expect(body.id).toBe('cat-1')
    expect(body.title).toBe('新标题')
    expect(body.icon).toBe('Folder')
    expect(body.enabled).toBe(false)
    expect(body.items).toHaveLength(2)
    const saved = committedJson() as { navigationItems: { id: string; title: string }[] }
    expect(saved.navigationItems[0]?.title).toBe('新标题')
  })

  it('嵌套子项缺 href 也 400', async () => {
    const res = await putCategory(
      req('/api/navigation/cat-1', 'PUT', { items: [{ id: 's-9', title: '没链接' }] }),
      params('cat-1'),
    )
    expect(res.status).toBe(400)
    expect(commitFile).not.toHaveBeenCalled()
  })

  it('非法 JSON 体 400 而不是 500', async () => {
    const bad = new Request('http://127.0.0.1:3000/api/navigation/cat-1', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    })
    const res = await putCategory(bad, params('cat-1'))
    expect(res.status).toBe(400)
  })

  it('匿名调用先被鉴权拦下（401），不走到校验', async () => {
    mockVerifyAdmin.mockResolvedValueOnce({ ok: false as const, error: 'Unauthorized', status: 401 })
    const res = await putCategory(req('/api/navigation/cat-1', 'PUT', { title: 'x' }), params('cat-1'))
    expect(res.status).toBe(401)
    expect(commitFile).not.toHaveBeenCalled()
  })
})

describe('整包保存 POST/PUT：文档白名单', () => {
  it('未知顶层键 400，不写库', async () => {
    const doc = { ...fixture(), sneaky: true }
    const res = await postWhole(req('/api/navigation', 'POST', doc))
    expect(res.status).toBe(400)
    expect(commitFile).not.toHaveBeenCalled()
  })

  it('子项缺标题 400，details 指到具体路径', async () => {
    const doc = fixture()
    doc.navigationItems[0].items[0] = { id: 's-1', href: 'https://example.com/1' } as never
    const res = await postWhole(req('/api/navigation', 'POST', doc))
    expect(res.status).toBe(400)
    expect(((await res.json()) as { details?: string[] }).details?.join(' ')).toContain('title')
    expect(commitFile).not.toHaveBeenCalled()
  })

  it('合法整包照常 200（PUT 同款）', async () => {
    expect((await postWhole(req('/api/navigation', 'POST', fixture()))).status).toBe(200)
    expect((await putWhole(req('/api/navigation', 'PUT', fixture()))).status).toBe(200)
    expect(commitFile).toHaveBeenCalledTimes(2)
  })
})

describe('[id]/items：子项增改删', () => {
  it('POST 缺 href 400；未知键 400', async () => {
    expect((await postItem(req('/api/navigation/cat-1/items', 'POST', { title: '没链接' }), params('cat-1'))).status).toBe(400)
    expect(
      (await postItem(req('/api/navigation/cat-1/items', 'POST', { title: 't', href: 'https://example.com/9', sneaky: 1 }), params('cat-1'))).status,
    ).toBe(400)
    expect(commitFile).not.toHaveBeenCalled()
  })

  it('POST 最小合法形状（标题 + 链接）200 且追加进库', async () => {
    const res = await postItem(
      req('/api/navigation/cat-1/items', 'POST', { title: '新站', href: 'https://example.com/9' }),
      params('cat-1'),
    )
    expect(res.status).toBe(200)
    const saved = committedJson() as { navigationItems: { items: { title: string }[] }[] }
    expect(saved.navigationItems[0]?.items).toHaveLength(3)
    expect(saved.navigationItems[0]?.items[2]?.title).toBe('新站')
  })

  it('PUT 下标非整数 / 子项缺标题都 400', async () => {
    expect(
      (await putItem(req('/api/navigation/cat-1/items', 'PUT', { index: 'x', item: { id: 's-1', title: 't', href: 'https://example.com/1' } }), params('cat-1'))).status,
    ).toBe(400)
    expect(
      (await putItem(req('/api/navigation/cat-1/items', 'PUT', { index: 0, item: { id: 's-1', href: 'https://example.com/1' } }), params('cat-1'))).status,
    ).toBe(400)
    expect(commitFile).not.toHaveBeenCalled()
  })

  it('PUT 合法全量替换 200', async () => {
    const res = await putItem(
      req('/api/navigation/cat-1/items', 'PUT', { index: 0, item: { id: 's-1', title: '改名', href: 'https://example.com/1' } }),
      params('cat-1'),
    )
    expect(res.status).toBe(200)
    const saved = committedJson() as { navigationItems: { items: { title: string }[] }[] }
    expect(saved.navigationItems[0]?.items[0]?.title).toBe('改名')
  })

  it('DELETE 下标 1.5 400；合法下标 200', async () => {
    expect((await deleteItem(req('/api/navigation/cat-1/items', 'DELETE', { index: 1.5 }), params('cat-1'))).status).toBe(400)
    expect((await deleteItem(req('/api/navigation/cat-1/items', 'DELETE', { index: 0 }), params('cat-1'))).status).toBe(200)
    const saved = committedJson() as { navigationItems: { items: unknown[] }[] }
    expect(saved.navigationItems[0]?.items).toHaveLength(1)
  })
})

describe('reorder / categories / extension', () => {
  it('reorder：下标非整数 400；带冗余 itemId 的管理端现行调用照常 200', async () => {
    expect((await postReorder(req('/api/navigation/reorder', 'POST', { sourceIndex: 'a', destinationIndex: 1 }))).status).toBe(400)
    const ok = await postReorder(
      req('/api/navigation/reorder', 'POST', { sourceIndex: 0, destinationIndex: 1, itemId: 'cat-1' }),
    )
    expect(ok.status).toBe(200)
  })

  it('reorder 越界仍 400（原有检查保留）', async () => {
    const res = await postReorder(req('/api/navigation/reorder', 'POST', { sourceIndex: 0, destinationIndex: 99 }))
    expect(res.status).toBe(400)
  })

  it('categories DELETE：缺 categoryId / 空串 400；不存在的分类 404；存在的 200', async () => {
    expect((await deleteSubCategory(req('/api/navigation/cat-1/categories', 'DELETE', {}), params('cat-1'))).status).toBe(400)
    expect((await deleteSubCategory(req('/api/navigation/cat-1/categories', 'DELETE', { categoryId: '' }), params('cat-1'))).status).toBe(400)
    expect((await deleteSubCategory(req('/api/navigation/cat-1/categories', 'DELETE', { categoryId: 'nope' }), params('cat-1'))).status).toBe(404)
    expect((await deleteSubCategory(req('/api/navigation/cat-1/categories', 'DELETE', { categoryId: 'sub-1' }), params('cat-1'))).status).toBe(200)
  })

  it('extension PUT 与 [id] PUT 同款白名单：未知键 400，合法补丁 200', async () => {
    expect(
      (await putExtension(req('/api/extension/cat-1', 'PUT', { title: 'x', sneaky: 1 }), params('cat-1'))).status,
    ).toBe(400)
    expect(commitFile).not.toHaveBeenCalled()
    const res = await putExtension(req('/api/extension/cat-1', 'PUT', { title: '扩展改名' }), params('cat-1'))
    expect(res.status).toBe(200)
    expect(((await res.json()) as { title: string }).title).toBe('扩展改名')
  })
})

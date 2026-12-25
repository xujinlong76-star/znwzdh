/**
 * 场景包分享链接一键装 — 守卫测试（先红后绿）。
 *
 * 覆盖：编码往返一致、损坏 payload 拒绝、超长拒绝、未知字段被清洗、
 * 超限装入报错。payload 只当数据清洗，绝不执行其中任何代码/URL 跳转。
 */
import { describe, expect, it } from 'vitest'
import {
  MAX_SCENE_SHARE_PAYLOAD_LENGTH,
  buildSceneShareUrl,
  decodeSceneShare,
  encodeSceneShare,
  installSharedScene,
} from '@/lib/modular/scene-share'
import {
  MAX_USER_SCENES,
  createUserScene,
  emptyUserScenesDoc,
  type UserScene,
  type UserScenesDoc,
} from '@/lib/modular/user-scenes'
import { DEFAULT_CONFIG } from '@/lib/modular/home-diy-storage'

function makeScene(overrides: Partial<UserScene> = {}): UserScene {
  return {
    id: 'scene_original',
    name: '考研冲刺',
    icon: '📚',
    pinnedSiteIds: ['site-a', 'site-b'],
    theme: { skinSlug: 'deep-sea', skinName: '深海', mode: 'dark' },
    layout: { ...DEFAULT_CONFIG, updatedAt: 1000 },
    workspaceFilter: 'ai',
    createdAt: 111,
    updatedAt: 222,
    lastUsedAt: 333,
    ...overrides,
  }
}

function docWithScenes(count: number): UserScenesDoc {
  let doc = emptyUserScenesDoc(1_700_000_000_000)
  for (let i = 0; i < count; i += 1) {
    const created = createUserScene(doc, {
      name: `场景 ${i + 1}`,
      state: {
        pinnedSiteIds: [],
        theme: { skinSlug: null, skinName: null, mode: null },
        layout: { ...DEFAULT_CONFIG, updatedAt: 1000 },
        workspaceFilter: null,
      },
    })
    expect(created.ok).toBe(true)
    doc = created.doc as UserScenesDoc
  }
  return doc
}

/** 测试内独立的 base64url 编码（构造攻击/未知字段 payload 用） */
function b64url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

describe('场景分享链接编码往返', () => {
  it('编码后解码：名称/图标/置顶/主题/筛选/布局一致，id 与时间戳不带过去', () => {
    const scene = makeScene()
    const encoded = encodeSceneShare(scene)
    expect(encoded.ok).toBe(true)
    if (!encoded.ok) return
    expect(encoded.payload).toMatch(/^[A-Za-z0-9_-]+$/)
    const decoded = decodeSceneShare(encoded.payload)
    expect(decoded.ok).toBe(true)
    if (!decoded.ok) return
    expect(decoded.scene.name).toBe('考研冲刺')
    expect(decoded.scene.icon).toBe('📚')
    expect(decoded.scene.pinnedSiteIds).toEqual(['site-a', 'site-b'])
    expect(decoded.scene.theme).toEqual({ skinSlug: 'deep-sea', skinName: '深海', mode: 'dark' })
    expect(decoded.scene.workspaceFilter).toBe('ai')
    expect(decoded.scene.layout.viewMode).toBe(scene.layout.viewMode)
    expect(decoded.scene.layout.accentColor).toBe(scene.layout.accentColor)
    // 接收方拿到的是新场景：不能沿用分享者的 id（会与本机已有场景撞 id）
    expect(decoded.scene.id).not.toBe('scene_original')
    expect(decoded.scene.lastUsedAt).toBeUndefined()
  })

  it('buildSceneShareUrl 生成带 scene-share 参数的首页链接', () => {
    const built = buildSceneShareUrl(makeScene(), 'https://www.58q8.com/')
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const url = new URL(built.url)
    expect(url.origin).toBe('https://www.58q8.com')
    expect(url.pathname).toBe('/')
    expect(url.searchParams.get('scene-share')).toBe(built.payload)
  })
})

describe('损坏 / 超长 payload 诚实拒绝', () => {
  it('空、非法字符、截断、非 JSON、版本不对、缺场景都拒绝并给原因', () => {
    const good = encodeSceneShare(makeScene())
    expect(good.ok).toBe(true)
    if (!good.ok) return
    const cases = [
      '',
      '!!!not-base64!!!',
      good.payload.slice(0, Math.floor(good.payload.length / 2)),
      b64url('not json at all'),
      b64url(JSON.stringify({ v: 99, scene: {} })),
      b64url(JSON.stringify({ v: 1 })),
      b64url(JSON.stringify({ v: 1, scene: { name: '', layout: null } })),
      b64url(JSON.stringify(['array', 'payload'])),
    ]
    for (const payload of cases) {
      const decoded = decodeSceneShare(payload)
      expect(decoded.ok, `payload 应被拒绝: ${payload.slice(0, 40)}`).toBe(false)
      if (!decoded.ok) expect(decoded.reason.length).toBeGreaterThan(0)
    }
  })

  it('超长 payload 解码拒绝；超大场景编码也拒绝（不生成打不开的链接）', () => {
    const tooLong = 'A'.repeat(MAX_SCENE_SHARE_PAYLOAD_LENGTH + 1)
    const decoded = decodeSceneShare(tooLong)
    expect(decoded.ok).toBe(false)
    if (!decoded.ok) expect(decoded.reason).toContain('过长')

    const huge = makeScene({
      pinnedSiteIds: Array.from({ length: 4000 }, (_, i) => `site-${i}-xxxxxxxxxx`),
    })
    const encoded = encodeSceneShare(huge)
    expect(encoded.ok).toBe(false)
    if (!encoded.ok) expect(encoded.reason).toContain('过长')
  })
})

describe('未知字段清洗（payload 只当数据）', () => {
  it('场景与布局里的未知字段、危险键、跳转/脚本字段一律不进装入结果', () => {
    const scene = makeScene()
    const payload = b64url(
      JSON.stringify({
        v: 1,
        evilTopLevel: 'x',
        scene: {
          name: scene.name,
          icon: scene.icon,
          pinnedSiteIds: [...scene.pinnedSiteIds, 'bad id!', 'site-a'],
          theme: { ...scene.theme, mode: 'dark', onload: 'alert(1)' },
          layout: { ...scene.layout, evilLayoutField: 'x', __proto__: { polluted: true } },
          workspaceFilter: 'ai',
          redirectUrl: 'https://evil.example/phish',
          script: 'alert(1)',
          __proto__: { polluted: true },
        },
      }),
    )
    const decoded = decodeSceneShare(payload)
    expect(decoded.ok).toBe(true)
    if (!decoded.ok) return
    const record = decoded.scene as unknown as Record<string, unknown>
    expect(record.redirectUrl).toBeUndefined()
    expect(record.script).toBeUndefined()
    expect(record.evilTopLevel).toBeUndefined()
    expect((decoded.scene.layout as unknown as Record<string, unknown>).evilLayoutField).toBeUndefined()
    expect((decoded.scene.theme as unknown as Record<string, unknown>).onload).toBeUndefined()
    expect(decoded.scene.pinnedSiteIds).toEqual(['site-a', 'site-b'])
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

describe('一键装入本机场景', () => {
  it('装入成功追加新场景，不改当前/默认场景；重名只提醒不拒绝', () => {
    const doc = docWithScenes(1)
    const encoded = encodeSceneShare(makeScene({ name: '场景 1' }))
    expect(encoded.ok).toBe(true)
    if (!encoded.ok) return
    const decoded = decodeSceneShare(encoded.payload)
    expect(decoded.ok).toBe(true)
    if (!decoded.ok) return
    const installed = installSharedScene(doc, decoded.scene)
    expect(installed.ok).toBe(true)
    if (!installed.ok || !installed.doc || !installed.scene) return
    expect(installed.doc.scenes).toHaveLength(2)
    expect(installed.doc.activeSceneId).toBe(doc.activeSceneId)
    expect(installed.doc.defaultSceneId).toBe(doc.defaultSceneId)
    expect(installed.duplicateName).toBe(true)
    expect(installed.scene.id).not.toBe(doc.scenes[0].id)
  })

  it('场景数已达上限时装入诚实报错，原 doc 不变', () => {
    const doc = docWithScenes(MAX_USER_SCENES)
    const decoded = decodeSceneShare(
      (() => {
        const encoded = encodeSceneShare(makeScene())
        if (!encoded.ok) throw new Error('encode failed')
        return encoded.payload
      })(),
    )
    expect(decoded.ok).toBe(true)
    if (!decoded.ok) return
    const installed = installSharedScene(doc, decoded.scene)
    expect(installed.ok).toBe(false)
    if (!installed.ok) expect(installed.reason).toContain(`${MAX_USER_SCENES}`)
    expect(doc.scenes).toHaveLength(MAX_USER_SCENES)
  })
})

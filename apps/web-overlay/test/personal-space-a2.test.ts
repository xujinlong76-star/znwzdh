/**
 * A2 个人起始页·多空间 守卫测试（先红后绿）。
 *
 * 锁住核心契约：
 *  1. 工作 / 学习 / 生活 / 长辈四空间预设完整，长辈空间默认特大字 + 高对比适老 + 本国优先；
 *  2. 全部默认快拨站点真实存在于 navigation.json，本地 /brand-icons/* 实存非空，场景链接来自 SCENE_PACKS；
 *  3. 严格空间隔离：收藏 / 置顶快拨 / 最近访问 / 皮肤 / 字号 / 本国优先互不污染，单空间清除不误伤其他空间；
 *  4. 坏数据诚实返回 corrupt=true 拒绝静默覆盖；访客键与账号键物理隔离，未登录→登录合并零丢失；
 *  5. 书签导入三铁律：纯本地 parseNetscapeBookmarks 解析不上传、inspectPrivacy 隐私链接绝不出端（同步 op 必过滤）、写前生成回滚快照且可一键还原；
 *  6. 匿名缓存零泄漏：page.tsx 与 src/lib/server/* 零读个人空间键；PersonalSpaceBar 走 ssr:false 懒加载；SSR 首帧无用户私有数据；
 *  7. UI 规范：图片/图标直角 rounded-none、品牌 58q8、零广告/零假评分、最小接入 navigation-content.tsx。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  PERSONAL_SPACE_IDS,
  PERSONAL_SPACE_PRESETS,
  PERSONAL_SPACES_GUEST_KEY,
  buildSpaceSyncOps,
  clearSpaceData,
  createDefaultPersonalSpacesState,
  importBookmarksIntoSpace,
  isDomesticSpaceHost,
  mergeGuestSpacesIntoAccount,
  orderSpacePins,
  parsePersonalSpacesState,
  recordSpaceVisit,
  resolvePersonalSpaceStorageKey,
  rollbackLastSpaceImport,
  toggleSpaceFavorite,
  toggleSpacePin,
  updateSpacePreferences,
  type PersonalSpaceId,
} from '@/lib/personal-spaces'
import { PersonalSpaceBar } from '@/components/personal-space-bar'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')

function overlayFile(rel: string): string {
  const hit = resolve(REPO_ROOT, 'apps/web-overlay', rel)
  if (!existsSync(hit)) throw new Error(`找不到 overlay 文件: ${rel}`)
  return readFileSync(hit, 'utf8')
}

function loadNavIds(): Set<string> {
  const raw = JSON.parse(overlayFile('src/navsphere/content/navigation.json')) as {
    navigationItems?: Array<{
      items?: Array<{ id?: string }>
      subCategories?: Array<{ items?: Array<{ id?: string }> }>
    }>
  }
  const set = new Set<string>()
  for (const cat of raw.navigationItems ?? []) {
    for (const item of cat.items ?? []) if (item.id) set.add(item.id)
    for (const sub of cat.subCategories ?? []) {
      for (const item of sub.items ?? []) if (item.id) set.add(item.id)
    }
  }
  return set
}

function loadSceneIds(): Set<string> {
  const src = readFileSync(resolve(REPO_ROOT, 'apps/api/src/ai-finder.ts'), 'utf8')
  return new Set([...src.matchAll(/^\s+id:\s+"([^"]+)",/gm)].map((m) => m[1]!))
}

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name)
    if (ent.isDirectory()) walkFiles(full, out)
    else if (/\.(ts|tsx)$/.test(ent.name)) out.push(full)
  }
  return out
}

describe('A2 多空间预设：真实站点、图标非空、长辈模式默认值', () => {
  it('四空间（工作/学习/生活/长辈）齐全且长辈默认特大字适老', () => {
    expect(PERSONAL_SPACE_IDS).toEqual(['work', 'study', 'life', 'elder'])
    const labels = PERSONAL_SPACE_IDS.map((id) => PERSONAL_SPACE_PRESETS[id].label)
    expect(labels).toEqual(['工作', '学习', '生活', '长辈'])
    expect(PERSONAL_SPACE_PRESETS.elder.defaultFontSize).toBe('xlarge')
    expect(PERSONAL_SPACE_PRESETS.elder.defaultElderMode).toBe(true)
    expect(PERSONAL_SPACE_PRESETS.elder.defaultDomesticFirst).toBe(true)
    expect(PERSONAL_SPACE_PRESETS.work.defaultElderMode).toBe(false)
  })

  it('默认快拨与场景链接全部真实存在，本地图标实存非空，零广告零假评分', () => {
    const navIds = loadNavIds()
    const sceneIds = loadSceneIds()
    const adRe = /(赞助|推广|sponsored|竞价排名|联盟返佣|广告位|投放广告)/i
    const fakeRe = /(4\.\d分|5\.0分|5星|10万\+|全网第一|全网最全|最强神器)/i
    for (const id of PERSONAL_SPACE_IDS) {
      const preset = PERSONAL_SPACE_PRESETS[id]
      expect(`${preset.label} ${preset.description}`).not.toMatch(adRe)
      expect(`${preset.label} ${preset.description}`).not.toMatch(fakeRe)
      expect(preset.defaultPins.length).toBeGreaterThanOrEqual(4)
      for (const pin of preset.defaultPins) {
        expect(navIds.has(pin.id), `${id}/${pin.id} 不在 navigation.json`).toBe(true)
        expect(pin.href).toBe(`/site/${pin.id}`)
        expect(pin.icon.startsWith('/brand-icons/')).toBe(true)
        const iconPath = resolve(REPO_ROOT, 'apps/web-overlay/public', pin.icon.replace(/^\/+/, ''))
        expect(existsSync(iconPath), `图标缺失: ${pin.icon}`).toBe(true)
        expect(statSync(iconPath).size, `图标为空: ${pin.icon}`).toBeGreaterThan(0)
      }
      for (const sc of preset.sceneLinks) {
        expect(sc.href.startsWith('/scenes/')).toBe(true)
        const sid = sc.href.slice('/scenes/'.length)
        expect(sceneIds.has(sid), `${id} 场景不存在: ${sid}`).toBe(true)
      }
    }
  })
})

describe('A2 空间隔离、单空间清除与坏数据保护', () => {
  it('四空间收藏 / 置顶快拨 / 最近访问 / 皮肤 / 字号 / 本国优先完全隔离', () => {
    let s = createDefaultPersonalSpacesState()
    s = toggleSpaceFavorite(s, 'work', 'nav-1a3d3fffa479')
    s = toggleSpacePin(s, 'work', 'nav-6b7a84a89e85')
    s = recordSpaceVisit(s, 'work', {
      id: 'nav-1a3d3fffa479',
      title: 'Kimi PPT助手',
      href: '/site/nav-1a3d3fffa479',
      icon: '/brand-icons/kimi-2.png',
    }, 1000)
    s = updateSpacePreferences(s, 'work', { fontSize: 'large', accent: 'violet', domesticFirst: false })

    // 其他空间完全不受影响
    for (const other of ['study', 'life', 'elder'] as PersonalSpaceId[]) {
      expect(s.spaces[other].favoriteIds).toEqual([])
      expect(s.spaces[other].recentVisits).toEqual([])
      expect(s.spaces[other].fontSize).toBe(PERSONAL_SPACE_PRESETS[other].defaultFontSize)
      expect(s.spaces[other].accent).toBe(PERSONAL_SPACE_PRESETS[other].defaultAccent)
      expect(s.spaces[other].domesticFirst).toBe(PERSONAL_SPACE_PRESETS[other].defaultDomesticFirst)
    }

    // 清除 work 不得误伤 study 的数据
    s = toggleSpaceFavorite(s, 'study', 'nav-8cc857bd66f6')
    const afterClear = clearSpaceData(s, 'work')
    expect(afterClear.spaces.work.favoriteIds).toEqual([])
    expect(afterClear.spaces.work.recentVisits).toEqual([])
    expect(afterClear.spaces.work.fontSize).toBe(PERSONAL_SPACE_PRESETS.work.defaultFontSize)
    expect(afterClear.spaces.study.favoriteIds).toEqual(['nav-8cc857bd66f6'])
  })

  it('坏 JSON 诚实返回 corrupt=true 且拒绝静默覆盖，访客键与账号键物理隔离', () => {
    const bad = parsePersonalSpacesState('{broken-json')
    expect(bad.corrupt).toBe(true)
    const empty = parsePersonalSpacesState(null)
    expect(empty.corrupt).toBe(false)
    expect(empty.state.activeSpace).toBe('work')

    expect(resolvePersonalSpaceStorageKey(null)).toBe(PERSONAL_SPACES_GUEST_KEY)
    expect(resolvePersonalSpaceStorageKey('anon-12345')).toBe(PERSONAL_SPACES_GUEST_KEY)
    const userA = resolvePersonalSpaceStorageKey('user-alpha')
    const userB = resolvePersonalSpaceStorageKey('user-beta')
    expect(userA).not.toBe(PERSONAL_SPACES_GUEST_KEY)
    expect(userA).not.toBe(userB)
  })

  it('未登录→登录合并零丢失（收藏/置顶/自定义书签按 URL 指纹去重/最近访问时间倒序）', () => {
    let guest = createDefaultPersonalSpacesState()
    guest = toggleSpaceFavorite(guest, 'life', 'nav-fd71b93480c0')
    guest = recordSpaceVisit(guest, 'life', {
      id: 'nav-fd71b93480c0',
      title: '顺丰速运',
      href: '/site/nav-fd71b93480c0',
      icon: '/brand-icons/sf-express.png',
    }, 2000)
    guest = importBookmarksIntoSpace(
      guest,
      'life',
      '<DL><DT><A HREF="https://example.com/?utm_source=guest">示例工具</A></DL>',
      2000,
    ).state

    let account = createDefaultPersonalSpacesState()
    account = toggleSpaceFavorite(account, 'life', 'nav-585fa0c618e7')
    account = importBookmarksIntoSpace(
      account,
      'life',
      '<DL><DT><A HREF="https://example.com/">示例工具重复</A></DL>',
      1500,
    ).state

    const merged = mergeGuestSpacesIntoAccount(guest, account)
    expect(merged.spaces.life.favoriteIds).toEqual(
      expect.arrayContaining(['nav-fd71b93480c0', 'nav-585fa0c618e7']),
    )
    expect(merged.spaces.life.customPins).toHaveLength(1)
    expect(merged.spaces.life.recentVisits[0]?.id).toBe('nav-fd71b93480c0')
  })
})

describe('A2 书签导入三铁律：纯本地解析 / 隐私绝不出端 / 落库前回滚快照', () => {
  it('私密/内网/含令牌 URL 标 localOnly 且同步 op 严格排除，写前有快照可回滚', () => {
    const html = [
      '<DL>',
      '<DT><A HREF="https://github.com/vercel/next.js">Next.js 公开仓</A>',
      '<DT><A HREF="http://192.168.1.10/admin">家里路由器后台</A>',
      '<DT><A HREF="https://example.com/private?token=secret123">带令牌私链</A>',
      '<DT><A HREF="https://user:pass@corp.example.com/">内嵌密码内网</A>',
      '<DT><A HREF="https://docs.google.com/document/d/abc123">个人私密文档</A>',
      '<DT><A HREF="javascript:alert(1)">危险伪协议</A>',
      '<DT><A HREF="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">data 伪协议</A>',
      '<DT><A HREF="vbscript:msgbox(1)">vbscript 伪协议</A>',
      '</DL>',
    ].join('\n')

    const before = toggleSpaceFavorite(createDefaultPersonalSpacesState(), 'work', 'nav-6b7a84a89e85')
    const imported = importBookmarksIntoSpace(before, 'work', html, 5000)

    expect(imported.addedCount).toBe(5)
    expect(imported.privacyLockedCount).toBe(4)
    expect(imported.publicCount).toBe(1)
    expect(imported.snapshot).not.toBeNull()
    expect(imported.snapshot?.spaceId).toBe('work')
    // 伪协议全拒：javascript:/data:/vbscript: 均不得进入 customPins（CodeQL 补全断言）
    for (const scheme of ['javascript:', 'data:', 'vbscript:']) {
      expect(
        imported.state.spaces.work.customPins.every((p) => !p.href.toLowerCase().startsWith(scheme)),
        `伪协议 ${scheme} 泄漏进 customPins`,
      ).toBe(true)
    }

    // 显式把隐私锁定书签也加入本空间收藏，验证同步 op 在双层均绝不放行私链
    let stateWithPrivFav = imported.state
    const privPins = imported.state.spaces.work.customPins.filter((p) => p.localOnly)
    expect(privPins.length).toBe(4)
    for (const pp of privPins) {
      stateWithPrivFav = toggleSpaceFavorite(stateWithPrivFav, 'work', pp.id)
    }
    const syncOps = buildSpaceSyncOps(stateWithPrivFav, 'work')
    const serialized = JSON.stringify(syncOps)
    expect(serialized).not.toContain('192.168.1.10')
    expect(serialized).not.toContain('token=secret123')
    expect(serialized).not.toContain('user:pass@')
    expect(serialized).not.toContain('docs.google.com')
    for (const pp of privPins) {
      expect(syncOps.some((op) => op.siteId === pp.id), `隐私书签 ${pp.id} 泄漏进同步 op`).toBe(false)
    }
    expect(serialized).toContain('nav-6b7a84a89e85')

    // 一键回滚恢复到导入前精确状态
    const restored = rollbackLastSpaceImport(imported.state, imported.snapshot!)
    expect(restored.spaces.work.customPins).toEqual([])
    expect(restored.spaces.work.favoriteIds).toEqual(['nav-6b7a84a89e85'])
  })
})

describe('A2 匿名缓存零泄漏、懒加载与 UI 纪律', () => {
  it('page.tsx 与 src/lib/server/* 绝不读个人空间键/长辈键/用户身份键', () => {
    const serverFiles = [
      resolve(REPO_ROOT, 'apps/web-overlay/src/app/page.tsx'),
      ...walkFiles(resolve(REPO_ROOT, 'apps/web-overlay/src/lib/server')),
    ]
    const forbidden = /navhub\.personalSpaces|ELDER_MODE_STORAGE_KEY|navhub\.elderMode|USER_ID_STORAGE_KEY/
    for (const fp of serverFiles) {
      const content = readFileSync(fp, 'utf8')
      expect(content, `服务端缓存路径泄漏个人状态读取: ${fp}`).not.toMatch(forbidden)
    }
  })

  it('PersonalSpaceBar 走 ssr:false 懒加载并最小接入 navigation-content.tsx，SSR 不含私有态', () => {
    const lazySrc = overlayFile('src/components/navigation-content-lazy.tsx')
    expect(lazySrc).toContain('PersonalSpaceBar')
    expect(lazySrc).toContain("import('@/components/personal-space-bar')")
    expect(lazySrc).toContain('ssr: false')

    const navSrc = overlayFile('src/components/navigation-content.tsx')
    expect(navSrc).toContain('PersonalSpaceBar')
    expect(navSrc).toContain('<PersonalSpaceBar')

    const barSrc = overlayFile('src/components/personal-space-bar.tsx')
    expect(barSrc).toContain('rounded-none')
    expect(barSrc).toContain('58q8')
    expect(barSrc).toContain('syncFavoritesBatch')
    expect(barSrc).toContain('recordOfflineVisit')
    expect(barSrc).toContain('setElderMode')
    expect(barSrc).toContain('纯本地解析')

    const html = renderToString(createElement(PersonalSpaceBar))
    expect(html).toContain('data-testid="personal-space-bar"')
    expect(html).toContain('工作')
    expect(html).toContain('学习')
    expect(html).toContain('生活')
    expect(html).toContain('长辈')
    expect(html).not.toMatch(/undefined|NaN|赞助|推广|user-alpha/)
  })
})

describe('A2 本国优先真排序（审核补真）', () => {
  it('domesticFirst 时 .cn 与国内站排前，关闭时保持原序', () => {
    const pins = [
      { id: 'a', host: 'gamma.app' },
      { id: 'b', host: '12306.cn' },
      { id: 'c', host: 'arxiv.org' },
      { id: 'd', host: 'cnki.net' },
    ]
    expect(orderSpacePins(pins, true).map((p) => p.id)).toEqual(['b', 'd', 'a', 'c'])
    expect(orderSpacePins(pins, false).map((p) => p.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(isDomesticSpaceHost('www.gov.cn')).toBe(true)
    expect(isDomesticSpaceHost('scholar.google.com')).toBe(false)
    expect(isDomesticSpaceHost('')).toBe(false)
  })
})

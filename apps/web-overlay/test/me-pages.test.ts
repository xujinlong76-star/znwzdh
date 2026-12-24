import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 第二批用户中心的静态守卫：页面存在、可访问性地标、关键接口接线。
 * 这里刻意检查源码字符串而不是渲染：路由依赖 NextAuth 会话与中枢，
 * 渲染测试需要整套运行时；这些断言保证的是「功能没有被后续改动删掉」。
 *
 * P1-1 分层：本文件只做**存在性与接线**守卫（文件/路由/API 路径/导航入口）。
 * 页面渲染出来的状态与文案交给 `e2e/user-center.spec.ts`，不在源码里重复断言
 * 同一句文案，也不把实现写成哪一行（如 STAT_ITEMS 的精确字面量）。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, '/')
    return s.includes('/web-overlay/') || s.endsWith('/web-overlay')
  }
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录')
  return hit
}
const ROOT = overlayRoot()
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

describe('用户中心第二批页面', () => {
  it('统一子导航覆盖全部管理分区并挂在相关页面', () => {
    const nav = read('src/components/user-center/user-center-nav.tsx')
    // 2026-12-11 双设置面合并：'/preferences' 收敛为 '/me/settings' + 页内锚点分区。
    for (const href of ["'/me'", "'/me/account'", "'/me/workspaces'", "'/favorites'", "'/me/history'", "'/me/plugins'", "'/me/settings'", "'/me/settings#profile'", "'/me/settings#ai'", "'/me/vault'", "'/me/data'", "'/me/notifications'"]) {
      expect(nav).toContain(href)
    }
    expect(nav).toContain('aria-current')
    // 2026-11-30 用户中心壳层：6 个一级页面改由 UserCenterShell / AppUserCenterShell
    // 提供统一顶栏（路由表见 src/config/userCenterNav.ts），旧版 UserCenterNav
    // 只保留给尚未接入壳层的 /me/* 子路由（成长、历史、数据等）与 /me/layout
    // 的 MeLayoutChrome 分流。下列页面源码里不再出现 <UserCenterNav />。
    expect(read('src/app/me/layout.tsx')).toContain('MeLayoutChrome')
    // 概览页已改服务端壳：统一子导航壳由其客户端视图 me-overview-view 渲染（page 只读会话注入数据）
    expect(read('src/app/me/me-overview-view.tsx')).toContain('<AppUserCenterShell')
    expect(read('src/app/me/plugins/page.tsx')).toContain('<AppUserCenterShell')
    expect(read('src/app/me/account/page.tsx')).toContain('<AppUserCenterShell')
    expect(read('src/app/favorites/layout.tsx')).toContain('<AppUserCenterShell')
    // 2026-12-11 双设置面合并：/preferences 路由已删除，旧 URL 由 next.config
    // 配置层永久重定向到 /me/settings；设置页壳层由 /me/layout 的 MeLayoutChrome 提供。
    expect(existsSync(join(ROOT, 'src/app/preferences/page.tsx'))).toBe(false)
    const nextConfig = read('next.config.js')
    expect(nextConfig).toContain('source: "/preferences"')
    expect(nextConfig).toContain('destination: "/me/settings"')
    for (const rel of [
      'src/app/me/page.tsx',
      'src/app/me/plugins/page.tsx',
      'src/app/me/account/page.tsx',
      'src/app/favorites/page.tsx',
      'src/app/favorites/shelved/page.tsx',
      'src/app/favorites/stale/page.tsx',
      'src/app/favorites/trash/page.tsx',
    ]) {
      expect(read(rel), `${rel} 不得再渲染旧版导航（壳层已接管顶栏）`).not.toContain('<UserCenterNav />')
    }
  })

  it('BFF 同时覆盖 /api/me 本身与子路径（可选 catch-all）', () => {
    const rel = 'src/app/api/me/[[...path]]/route.ts'
    expect(existsSync(join(ROOT, rel)), 'BFF 必须是可选 catch-all，否则 GET /api/me 会 404').toBe(true)
    const src = read(rel)
    expect(src).toContain("path[0] === 'sync'")
    /**
     * 2026-11-28（W32）：原断言锚 `const suffix = path.length > 0`，已随 SSRF 收口
     * 失效——BFF 不再手拼 `HUB_BASE + '/api/me' + suffix`，改为
     * `buildPinnedHubUrl(HUB_BASE, ['me', ...path], request.nextUrl.search || '')`
     * （HEAD 与工作树同为 0 命中）。断言要守的行为是「子路径逐段拼进中枢 URL、
     * 且不靠字符串拼接直连」，因此改为断 pinned URL 构造 + guardedFetch 出口，
     * 并反向禁止旧的 `HUB_BASE + '/api/me' + suffix` 拼法回潮。
     */
    expect(src).toContain("buildPinnedHubUrl(HUB_BASE, ['me', ...path]")
    expect(src).toContain('await guardedFetch(')
    expect(src).not.toMatch(/HUB_BASE\s*\+\s*['"]\/api\/me['"]\s*\+\s*suffix/)
  })

  it('搜索历史页有地标、分页与删除接线', () => {
    const src = read('src/app/me/history/page.tsx')
    expect(src).toContain('id="main-content"')
    expect(src).toContain('fetchSearchHistoryPage')
    expect(src).toContain('deleteSearchHistoryItem')
    expect(src).toContain('clearCloudSearchHistory')
    expect(src).toContain('加载更多')
  })

  it('数据页有导出与二次确认删除', () => {
    const src = read('src/app/me/data/page.tsx')
    expect(src).toContain('id="main-content"')
    expect(src).toContain("'/api/me/export'")
    expect(src).toContain("fetch('/api/me'")
    // 29cb8f8e（fix(web-budget)）：删除确认逻辑从 page.tsx 抽成独立组件
    // MeDataDangerZone（next/dynamic ssr:false 按需加载），以下两条断言跟随
    // 新位置改读该组件；页面仍挂载组件，接线不断。
    const zone = read('src/components/user-center/me-data-danger-zone.tsx')
    expect(zone).toContain("confirm: 'DELETE'")
    // 删除动作必须受输入框解锁，不能一个按钮直接删
    expect(zone).toContain("confirmText.trim().toUpperCase() !== 'DELETE'")
    expect(src).toContain('MeDataDangerZone')
  })

  it('用户中心子页保持 noindex', () => {
    const layout = read('src/app/me/layout.tsx')
    expect(layout).toContain('robots: { index: false')
  })

  it('概览页接个性化开关与信号清理，设置/资料/自检分别落在独立页面', () => {
    // 本批把 /me 拆成「仪表盘 + /me/settings + /me/account」：
    // 断言原意不变，只是按职责去对应文件里找接线。
    const overview = ['src/app/me/page.tsx', 'src/app/me/me-view.tsx', 'src/lib/me-settings-save.ts'].map(read).join('\n')
    const dashboard = read('src/components/user-center/dashboard/stats-grid.tsx')
    const account = read('src/app/me/account/account-view.tsx')
    const settingsHook = read('src/hooks/use-me-settings.ts')

    expect(overview).toContain('/api/me/settings')
    expect(overview).toContain('verifySettingsConsistency')
    expect(overview).toContain('clearProfileSignals')
    // 锚到真实调用（不是注释）：account-view 用 fetch('/api/me/profile', { method: 'PATCH' })
    expect(account).toContain("fetch('/api/me/profile'")
    expect(account).toContain('/api/me/diagnostics')
    expect(account).toContain('runClientStorageDiagnostics')
    expect(settingsHook).toContain('/api/me/settings')
    expect(settingsHook).toContain('verifySettingsConsistency')
    expect(dashboard).toContain("'/me/history'")
    expect(dashboard).toContain("'/me/data'")
    expect(dashboard).not.toContain("href: '/favorites'\\n                      <Search")
  })

  it('画像分区接入身份变更监听且搜索历史入口指向 /me/history', () => {
    // 2026-12-11 双设置面合并：原 /preferences 页面逻辑迁入设置页画像分区组件。
    const src = read('src/components/user-center/preference-profile-section.tsx')
    expect(src).toContain('href="/me/history"')
    expect(src).not.toContain('href="/favorites">\n                      <Search')
    expect(src).toContain('navhub_identity_merged')
  })

  it('收藏页接入文件夹和备注管理', () => {
    // T14 拆分后：夹子 CRUD/重排/迁移在 hook，页面保留渲染与卡片级操作
    const src = ['src/app/favorites/page.tsx', 'src/hooks/use-favorites-folder-manager.ts'].map(read).join(' ')
    expect(src).toContain('createFavoriteFolder')
    expect(src).toContain('updateFavoriteFolder')
    expect(src).toContain('updateFavoriteMeta')
    expect(src).toContain('收藏夹')
    expect(src).toContain('未分组')
  })
})

describe('金库版本前置条件（客户端）', () => {
  it('saveCloudVault 支持 expectedVersion 并识别 409', () => {
    // 2026-12-04 巨型模块拆分批二：navhub-api 按域拆至 src/lib/navhub-api/vault.ts，读入口+子模块合并源码，断言意图不变。
    const src = read('src/lib/navhub-api.ts') + read('src/lib/navhub-api/vault.ts')
    expect(src).toContain('expectedVersion?: number')
    expect(src).toContain('res.status === 409')
    expect(src).toContain('conflict: true')
  })

  it('首页 DIY 同步会先取云端版本并在冲突时提示', () => {
    const io = read('src/lib/modular/home-diy-io.ts')
    expect(io).toContain('expectedVersion')
    expect(io).toContain('云端金库已被其它设备更新')
    const dialog = read('src/components/home-diy-backup-dialog.tsx')
    expect(dialog).toContain('checkCloudVaultStatus()')
    expect(dialog).toContain('res.conflict')
  })
})

describe('用户中心与插件市场 V5 回归守卫', () => {
  it('account-card 与 entry-groups 遵循存储契约，不出现裸键名', () => {
    const card = read('src/components/user-center/dashboard/account-card.tsx')
    const entries = read('src/components/user-center/dashboard/entry-groups.tsx')

    expect(card).not.toContain("'navhub_favorites'")
    expect(card).not.toContain("'navhub_anon_identity'")
    expect(card).toContain('FAVORITES_STORAGE_KEY')
    expect(card).toContain('ANON_ID_STORAGE_KEY')

    expect(entries).not.toContain("'navhub_favorites'")
    expect(entries).toContain('FAVORITES_STORAGE_KEY')
    expect(entries).toContain('data-telemetry')
  })

  it('settings-panel 提供 #shortcuts 锚点与键盘矩阵', () => {
    const settings = read('src/components/user-center/settings-panel.tsx')
    expect(settings).toContain('id="shortcuts"')
    expect(settings).toContain('快捷键与键盘微动作速查矩阵')
  })

  it('plugin-market-board 专题激活态由纯函数派生', () => {
    const board = read('src/components/plugin-market-board.tsx')
    expect(board).toContain('resolveActiveTopicId')
    // F-2 星标视图：星标时 activeTopicId 为 ''（不走专题派生），非星标仍由纯函数
    // resolveActiveTopicId 派生；useMemo 依赖含 starredOnly。
    expect(board).toContain("() => (starredOnly ? '' : resolveActiveTopicId(kind, q, sort))")
    expect(board).toContain('[kind, q, sort, starredOnly]')
  })
})


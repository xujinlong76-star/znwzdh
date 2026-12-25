/**
 * 单40 插件市场安全全链路守卫（前端侧）：
 * 1. search-pack-runtime 协议/来源/前缀校验（防 javascript:/data:/凭据 URL 注入 localStorage 或直达）；
 * 2. theme-runtime getActiveTheme 反序列化校验与白名单 token 过滤；
 * 3. plugin-install-modal 卸载主题仅重置当前激活主题（防误清他主题）+ 预设预览提交前置校验（防服务端/本地状态撕裂）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SEARCH_PACKS_STORAGE_KEY,
  getCustomSearchEngines,
  matchSearchShortcut,
  registerSearchPackEngines,
} from '../src/lib/plugins/search-pack-runtime'
import { THEME_STORAGE_KEY, getActiveTheme } from '../src/lib/plugins/theme-runtime'

afterAll(() => {
  vi.resetModules()
})

const HERE = dirname(fileURLToPath(import.meta.url))
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('overlay 缺少文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

function installMemoryLocalStorage() {
  const store = new Map<string, string>()
  const ls = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v))
    },
    removeItem: (k: string) => {
      store.delete(k)
    },
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
  }
  const win = {
    localStorage: ls,
    dispatchEvent: () => true,
  }
  vi.stubGlobal('window', win)
  vi.stubGlobal('localStorage', ls)
  return store
}

describe('单40 搜索引擎包协议/来源/前缀校验', () => {
  beforeEach(() => {
    installMemoryLocalStorage()
  })

  it('registerSearchPackEngines 拦截 javascript:/data:/vbscript:/凭据 URL 与非法前缀', () => {
    registerSearchPackEngines('evil-pack', [
      { name: 'JS', prefix: '!js', searchUrl: "javascript:alert('{q}')" },
      { name: 'Data', prefix: '!dt', searchUrl: 'data:text/html,<script>{q}</script>' },
      { name: 'VBS', prefix: '!vb', searchUrl: "vbscript:msgbox('{q}')" },
      { name: 'Cred', prefix: '!cr', searchUrl: 'https://user:pass@evil.example/search?q={q}' },
      { name: 'BadPrefix', prefix: 'nobang', searchUrl: 'https://ok.example/search?q={q}' },
      { name: 'Safe', prefix: '!ok', searchUrl: 'https://ok.example/search?q={q}', icon: 'javascript:alert(1)' },
    ])
    const saved = getCustomSearchEngines()
    expect(saved).toHaveLength(1)
    expect(saved[0]?.prefix).toBe('!ok')
    expect(saved[0]?.icon).toBeUndefined()
  })

  it('matchSearchShortcut 拒绝对已被污染的 localStorage 引擎拼出非 http(s) 直达链接', () => {
    const store = installMemoryLocalStorage()
    store.set(
      SEARCH_PACKS_STORAGE_KEY,
      JSON.stringify([
        { id: 'bad1', name: 'Bad', prefix: '!bad', searchUrl: 'javascript:alert({q})' },
        { id: 'bad2', name: 'Cred', prefix: '!crd', searchUrl: 'https://u:p@evil.example/?q={q}' },
      ]),
    )
    expect(matchSearchShortcut('!bad test').matched).toBe(false)
    expect(matchSearchShortcut('!crd test').matched).toBe(false)
  })
})

describe('单40 主题运行时持久化反序列化安全', () => {
  it('getActiveTheme 拒绝脏形状并过滤非白名单或非法 token', () => {
    const store = installMemoryLocalStorage()
    store.set(THEME_STORAGE_KEY, JSON.stringify({ name: '缺 slug' }))
    expect(getActiveTheme()).toBeNull()

    store.set(
      THEME_STORAGE_KEY,
      JSON.stringify({
        slug: 'ocean',
        name: 'Ocean',
        appliedAt: 1_700_000_000_000,
        tokens: {
          '--primary': '210 90% 50%',
          '--radius': 'url(javascript:alert(1))',
          '--evil-injected': 'red',
        },
      }),
    )
    const active = getActiveTheme()
    expect(active).not.toBeNull()
    expect(active?.tokens).toEqual({ '--primary': '210 90% 50%' })
  })
})

describe('单40 安装弹窗状态一致性与预览隔离', () => {
  it('卸载主题仅在卸载当前生效主题时才 resetTheme（避免误清其他主题）', () => {
    const src = overlaySource('src/components/plugins/plugin-install-modal.tsx')
    expect(src).toContain('getActiveTheme')
    expect(src).toContain("if (plugin.kind === 'theme' && getActiveTheme()?.slug === plugin.slug)")
  })

  it('workspace-preset 在调服务端 installPlugin 前先预检预览会话状态', () => {
    const src = overlaySource('src/components/plugins/plugin-install-modal.tsx')
    const installCallAt = src.indexOf('const res = await installPlugin(plugin.slug, effectiveIdentity, installOpts)')
    const preflightAt = src.indexOf('preflightPreviewSession')
    expect(preflightAt).toBeGreaterThan(-1)
    expect(installCallAt).toBeGreaterThan(-1)
    expect(preflightAt).toBeLessThan(installCallAt)
  })
})

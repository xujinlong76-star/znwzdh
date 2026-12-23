/**
 * 监听/定时器生命周期守卫（2026-12-23 每小时维护，承 #1343 Object URL 收口续扫）：
 * 全仓扫 src 下 setInterval/addEventListener 与 clear/remove 配对。
 * 实测结论：现存代码无真泄漏——失衡处全部属于单例 bindOnce、元素/PiP 窗口
 * 作用域、注入脚本字符串、once:true、EventSource close 五类（见下方白名单，
 * 每条写明类别与精确计数）。本守卫锁死该不变量：新增失衡（漏 remove/clear）
 * 或白名单计数变化都会先红，迫使新增监听要么配对清理、要么登记理由。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find((p) => {
    const s = p.replace(/\\/g, '/')
    return (s.includes('/web-overlay/') || s.endsWith('/web-overlay')) && existsSync(p)
  })
  if (!hit) throw new Error('无法定位 web-overlay 根目录')
  return hit
}

const ROOT = overlayRoot()

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

const count = (src: string, needle: string) => src.split(needle).length - 1

interface FileStats {
  rel: string
  add: number
  remove: number
  setInt: number
  clearInt: number
}

function scan(): FileStats[] {
  return walk(join(ROOT, 'src')).map((p) => {
    const code = stripComments(readFileSync(p, 'utf8'))
    return {
      rel: relative(ROOT, p).replace(/\\/g, '/'),
      add: count(code, 'addEventListener('),
      remove: count(code, 'removeEventListener('),
      setInt: count(code, 'setInterval('),
      clearInt: count(code, 'clearInterval('),
    }
  })
}

/**
 * add > remove 白名单：rel -> [add, remove, 类别]。
 * 类别限五类：singleton（bindOnce 只绑一次）/ scoped（元素或 PiP 窗口随其销毁）/
 * injected（注入脚本字符串，非本页监听）/ once（once:true 或 AbortSignal）/
 * eventsource（cleanup 里 close()）。
 */
const IMBALANCE_ALLOWLIST: Record<string, [number, number, string]> = {
  'src/lib/video-pip-content.ts': [1, 0, 'scoped: PiP 文档内按钮 click，随 PiP 窗口销毁'],
  'src/lib/video-opaque-sandbox.ts': [4, 2, 'injected: 2 处在沙箱注入脚本字符串内，其余 2 处配对 remove'],
  'src/lib/video-document-pip.ts': [1, 0, 'scoped: PiP 窗口 pagehide，随窗口销毁'],
  'src/lib/user-preferences.ts': [1, 0, 'singleton: bindOnce 守卫只绑一次'],
  'src/lib/plugin-shield-script.ts': [2, 0, 'injected: 首屏内联护盾脚本字符串'],
  'src/lib/navhub-api/search.ts': [2, 0, 'singleton: clickOutboxTriggersInstalled 只装一次'],
  'src/lib/modular/use-home-diy.ts': [5, 3, 'singleton: visitStats/accent 各 bindOnce，其余 3 处配对 remove'],
  'src/hooks/useTriageSettings.ts': [1, 0, 'singleton: bindOnce 守卫只绑一次'],
  'src/hooks/useHibernationSettings.ts': [1, 0, 'singleton: bindOnce 守卫只绑一次'],
  'src/hooks/useFavorites.ts': [2, 1, 'singleton: favoritesGlobalListenersBound 只绑一次，另 1 处配对 remove'],
  'src/contexts/VideoPlayerContext.tsx': [1, 0, 'scoped: PiP 窗口 pagehide，随窗口销毁'],
  'src/components/bookmark-importer.tsx': [1, 0, 'once: afterprint once:true + 60s 兜底清理'],
  'src/app/admin/AdminDashboardClient.tsx': [2, 0, 'eventsource: effect cleanup 里 sse.close()'],
  'src/app/admin/videos/components/HarvestModal.tsx': [1, 0, 'once: AbortSignal abort once:true'],
  'src/app/admin/jobs/page.tsx': [1, 0, 'eventsource: cleanup/重连前 es.close()'],
}

describe('监听/定时器生命周期守卫', () => {
  const stats = scan()

  it('扫描面非空（防路径漂移导致假绿）', () => {
    expect(stats.length).toBeGreaterThan(500)
    expect(stats.some((s) => s.setInt > 0)).toBe(true)
    expect(stats.some((s) => s.add > 0)).toBe(true)
  })

  it('每个 setInterval 文件都有 clearInterval', () => {
    const leaks = stats.filter((s) => s.setInt > 0 && s.clearInt === 0).map((s) => s.rel)
    expect(leaks).toEqual([])
  })

  it('addEventListener 失衡文件与白名单精确一致（新增失衡先登记理由）', () => {
    const actual: Record<string, [number, number]> = {}
    for (const s of stats) {
      if (s.add > s.remove) actual[s.rel] = [s.add, s.remove]
    }
    const expected: Record<string, [number, number]> = {}
    for (const [rel, [add, remove]] of Object.entries(IMBALANCE_ALLOWLIST)) {
      expected[rel] = [add, remove]
    }
    expect(actual).toEqual(expected)
  })

  it('白名单每条都写明五类理由之一', () => {
    for (const [, , reason] of Object.values(IMBALANCE_ALLOWLIST)) {
      expect(reason).toMatch(/^(singleton|scoped|injected|once|eventsource): /)
    }
  })
})

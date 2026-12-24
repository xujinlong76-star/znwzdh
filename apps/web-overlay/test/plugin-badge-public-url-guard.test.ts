import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 插件市场徽标（badge.svg）公网可达性守卫。
 *
 * 2026-12-24 生产实测（www.58q8.com/marketplace/gamer-bundle）：点开「获取动态 SVG 徽章」
 * 后预览图是裂图——`src=/api/plugins/<slug>/badge.svg`，`naturalWidth=0`；直接打开该
 * 地址返回 404 `{"code":"NOT_FOUND","message":"路由不存在: GET /api/plugins/<slug>/badge.svg"}`。
 *
 * 根因：徽章处理器只在中枢（apps/api）注册，前端可公网直达的唯一入口是同源代理
 * `/api/hub/*`。少写 `/hub` 的地址在 Next 侧没有任何处理器，预览图与「复制 Markdown /
 * 复制 SVG 地址」吐出去的都是死链。
 *
 * 本守卫钉两层：① 详情页所有 badge 地址都必须挂在 hub 代理前缀下；② 代理策略表必须把
 * 中枢那条 `:slug/badge.svg` 登记为 public（否则代理侧 403，同样是坏图）。顺带核对 e2e
 * 期望串没有把旧错路径写成断言——上一版正是因为 e2e 断言了 `/api/plugins/...` 才没变红。
 */
const HERE = dirname(fileURLToPath(import.meta.url))

const BADGE_MODAL = 'src/app/marketplace/[slug]/detail-modals.tsx'
const HUB_POLICY = 'src/lib/hub-route-policy.generated.ts'
const PUBLIC_PREFIX = '/api/hub/plugins/'

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

function repoFile(rel: string): string {
  // 测试跑在 apps/web/test 镜像里，仓库根在上三级（apps/<app>/test）
  return readFileSync(resolve(HERE, '..', '..', '..', rel), 'utf8')
}

/** 抽出源码里所有含 badge.svg 的字符串片段（模板串与普通串都覆盖） */
function badgeUrls(src: string): string[] {
  const quoted = src.match(/[`'"][^`'"]*badge\.svg[^`'"]*[`'"]/g) ?? []
  return [...new Set(quoted.map((s) => s.slice(1, -1)))]
}

describe('插件徽标公网地址走同源 hub 代理', () => {
  const modal = overlaySource(BADGE_MODAL)
  const urls = badgeUrls(modal)

  it('详情页确实发出了徽章地址（预览图 + 两处复制片段）', () => {
    // 至少 4 处：预览 <img src>、Markdown 复制、Markdown 展示、SVG 地址复制、SVG 展示
    expect(urls.length).toBeGreaterThanOrEqual(4)
    expect(modal).toContain('badge.svg')
    expect(modal).toMatch(/<img[\s\S]{0,400}badge\.svg/)
  })

  it('每一条徽章地址都挂在 /api/hub/plugins/ 下，没有裸 /api/plugins/ 直连', () => {
    const naked = urls.filter((u) => !u.includes(PUBLIC_PREFIX))
    expect(naked).toEqual([])
  })

  it('预览图用的是 slug 编码后的同源相对路径（跨站不能借去拼绝对地址）', () => {
    const imgStart = modal.indexOf('<img')
    expect(imgStart).toBeGreaterThan(-1)
    const imgBlock = modal.slice(imgStart, imgStart + 400)
    expect(imgBlock).toContain(PUBLIC_PREFIX)
    expect(imgBlock).toContain('encodeURIComponent(plugin.slug)')
  })
})

describe('代理策略表允许该徽章路径', () => {
  it('中枢 :slug/badge.svg 登记为 public，代理才会放行到 200', () => {
    const policy = overlaySource(HUB_POLICY)
    // 策略表登记的是中枢内部路径（代理剥掉 /api/hub 后转发），故这里不带 hub 前缀
    const entry = policy.split('\n').find((line) => line.includes('/plugins/:slug/badge.svg'))
    expect(entry, '策略表缺少 badge.svg 登记').toBeTruthy()
    expect(entry).toContain('"public"')
  })
})

describe('e2e 期望串与真实公网路径一致', () => {
  const spec = repoFile('e2e/plugin-market.spec.ts')

  it('复制的 Markdown / SVG 地址断言带 hub 前缀（旧版断言裸路径，把 bug 锁成了绿）', () => {
    const expectations = spec
      .split('\n')
      .filter((line) => line.includes('badge.svg') && line.includes('/api/'))
    expect(expectations.length).toBeGreaterThanOrEqual(2)
    const stale = expectations.filter((line) => !line.includes('/api/hub/plugins/'))
    expect(stale).toEqual([])
  })
})

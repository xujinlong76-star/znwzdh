import { afterAll, describe, expect, it, vi } from 'vitest'

// site-signals.ts 顶部 import react（hook 用）；本守卫只测纯函数，桩掉 react
// 让本地无完整依赖时也能跑（CI 有真 react，桩同样生效、不影响被测逻辑）。
vi.mock('react', () => ({ useEffect: () => {}, useState: () => [null, () => {}] }))

// mock 卫生：跨模块 mock 的文件必须 resetModules 兜底，防模块缓存跨文件污染
afterAll(() => vi.resetModules())

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { healthLayerDisplay } from '@/lib/site-signals'

/**
 * T3-INC 分层展示守卫（2026-12-18，内容质量审计 §1/§7）。
 *
 * 口径冻结（deliverables/product/内容质量审计-可派工单清单-1217.md §1）：
 * - B（health_ok=0 + 受保护地址）→「巡检受限，未验证」
 * - C（BOT_BLOCKED）→「站点在线，拒绝巡检」
 * - D（5xx/超时/断连/其它 error）与 E（error 为 null）→「巡检异常」
 * - B/C/D/E 一律不显示「已失效/不可用」，不进死链清理
 * - featured 152 条按层文案（展示层区分 B/C/D/E）
 *
 * 行为断言 + 源码结构断言混合：文案走函数返回值（实现换写法不影响断言），
 * 回归开关（allowBenchmarkNet）走源码结构（无运行时入口可测）。
 * 先红：无实现时 import 失败/函数缺失 → 红；实现后绿；删任一分支 → 对应红。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
type Health = { ok: boolean; error?: string | null }

const B = (): Health => ({ ok: false, error: '巡检受本地网络限制：解析到受保护地址 10.0.0.1' })
const C = (): Health => ({ ok: false, error: 'BOT_BLOCKED: 第 1 层 HTTP 403，站点在线但拒绝巡检抓取' })
const D = (): Health => ({ ok: false, error: 'HTTP 503 Service Unavailable' })
const E = (): Health => ({ ok: false, error: null })
const A = (): Health => ({ ok: true, error: null })

describe('T3-INC 健康分层展示文案（§1 冻结口径）', () => {
  it('B 层「受保护地址」→「巡检受限，未验证」，不显示死链词', () => {
    const d = healthLayerDisplay(B())!
    expect(d.label).toBe('巡检受限，未验证')
    expect(d.label).not.toMatch(/已失效|不可用/)
    expect(d.tone).toBe('warn')
  })

  it('C 层 BOT_BLOCKED →「站点在线，拒绝巡检」', () => {
    const d = healthLayerDisplay(C())!
    expect(d.label).toBe('站点在线，拒绝巡检')
    expect(d.label).not.toMatch(/已失效|不可用/)
    expect(d.tone).toBe('warn')
  })

  it('D 层（5xx/超时/断连）→「巡检异常」', () => {
    const d = healthLayerDisplay(D())!
    expect(d.label).toBe('巡检异常')
    expect(d.label).not.toMatch(/已失效|不可用/)
    expect(d.tone).toBe('warn')
  })

  it('E 层（无错误详情）→「巡检异常」', () => {
    const d = healthLayerDisplay(E())!
    expect(d.label).toBe('巡检异常')
    expect(d.label).not.toMatch(/已失效|不可用/)
  })

  it('A 层（健康）不套用受限文案', () => {
    // 健康态不返回受限标签（由 trendDisplay 呈现），null 即「不套用」
    expect(healthLayerDisplay(A())).toBeNull()
  })

  it('分层判定按 error 文本 + health_ok 组合，不只看 health_ok', () => {
    // 同为 ok=false，B/C/D/E 文案必须区分（防 health_ok=0 断死链）
    const labels = [healthLayerDisplay(B()), healthLayerDisplay(C()), healthLayerDisplay(D()), healthLayerDisplay(E())].map((d) => d!.label)
    expect(new Set(labels).size).toBeGreaterThanOrEqual(2)
    expect(labels).not.toContain('已失效')
    expect(labels).not.toContain('不可用')
  })
})

describe('T3-INC 回归：allowBenchmarkNet 不丢（§1 红线）', () => {
  const task = readFileSync(join(HERE, '..', '..', 'api', 'src', 'jobs', 'tasks', 'health-check.task.ts'), 'utf8')

  it('health-check 任务保留基准网放行点（fetchOpts/tlsFallbackOpts 两处）', () => {
    // 语义锚点：两处 guardedFetch 调用前各有一次放行分支（patrolResolver / benchmark net）
    expect(task).toMatch(/patrolResolver/)
    expect(task.match(/guardedFetch\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
  })

  it('BOT_BLOCKED 不标 broken：写回逻辑含前缀判定与不判死链注释', () => {
    expect(task).toMatch(/BOT_BLOCKED_ERROR_PREFIX/)
    expect(task).toMatch(/不判死链|不等于已死|不标\s*broken/)
  })
})

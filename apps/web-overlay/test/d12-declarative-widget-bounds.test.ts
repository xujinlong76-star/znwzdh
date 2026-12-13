import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

/**
 * D-12 守卫（2026-12-11 全站深扫）：声明式小组件取数必须限界——
 * endpoint 只许站内相对路径（第三方绝对地址会让访客浏览器持续向外发请求、
 * 暴露 IP/UA）；响应有字节上限；页面不可见时暂停轮询；失败指数退避。
 */
describe('D-12 声明式小组件取数限界', () => {
  const src = read('src/components/modular/modules/declarative-widget.tsx')

  it('endpoint 只接受站内相对路径，绝对 http(s) 被拒', () => {
    expect(src).toContain('isSameOriginWidgetEndpoint(endpoint)')
    expect(src).toContain('仅支持站内数据源')
  })

  it('响应读取有字节上限，不再裸 res.json()', () => {
    expect(src).toContain('MAX_WIDGET_RESPONSE_BYTES')
    expect(src).not.toContain('await res.json()')
  })

  it('轮询随页面可见性暂停，失败退避', () => {
    expect(src).toContain('visibilitychange')
    expect(src).toContain('document.hidden')
    expect(src).toContain('failureStreak')
  })
})

/**
 * 移动端触控扩区（W45x 第三簇）：内嵌小卡失败态与快捷搜索提交按钮 ≥44px。
 *
 * 规范：触控目标 ≥44×44px。这两个是本次审计清单里独立、无并行冲突的簇：
 *  - iframe-widget 失败态「新标签打开」<a> 与「再试一次」<Button> 原为 h-6(24px)；
 *  - quick-search-widget 搜索提交图标按钮原为 w-6 h-6(24px)。
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayRoot(): string {
  const c = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = c.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/'))
  if (!hit) throw new Error('无法定位 web-overlay 根')
  return hit
}
const ROOT = overlayRoot()
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

/** 竖向尺寸 ≥44px（min-h-11 / h-11 / min-h-[44px] / min-h-12 / min-h-14 …） */
function v44(cls: string): boolean {
  if (/min-h-\[44px\]|min-h-1[1-9]|min-h-\d\d/.test(cls)) return true
  const m = cls.match(/(?<![\w-])h-(\d+(?:\.\d+)?)(?!\d)/)
  return !!m && Number(m[1]) >= 11
}
/** 横向尺寸 ≥44px（min-w-11 / w-11 / min-w-[44px] …） */
function h44(cls: string): boolean {
  if (/min-w-\[44px\]|min-w-1[1-9]|min-w-\d\d/.test(cls)) return true
  const m = cls.match(/(?<![\w-])w-(\d+(?:\.\d+)?)(?!\d)/)
  return !!m && Number(m[1]) >= 11
}
/**
 * 取包含可见文本 anchor 的元素开标签里的 className（从文本向前回溯到最近的 <tag）。
 * 支持 className="..." / className='...'。
 */
function classOf(src: string, anchor: string, tag: string): string {
  const i = src.indexOf(anchor)
  if (i < 0) throw new Error('找不到锚点 ' + anchor)
  const head = src.slice(0, i)
  const open = head.lastIndexOf('<' + tag)
  if (open < 0) throw new Error('找不到 <' + tag + '> 起点')
  const el = src.slice(open, i + anchor.length)
  const cm = el.match(/className=(?:"([^"]*)"|'([^']*)')/)
  if (cm) return cm[1] || cm[2] || ''
  // 锚点位于 className 之后（如 type="submit"）：从元素起点向后扫
  const forward = src.slice(open, open + 500)
  const cm2 = forward.match(/className=(?:"([^"]*)"|'([^']*)')/)
  if (!cm2) throw new Error('找不到 className：' + anchor)
  return cm2[1] || cm2[2] || ''
}

describe('模块化小卡触控扩区 44px', () => {
  it('iframe-widget 失败态「新标签打开」与「再试一次」≥44px', () => {
    const src = read('src/components/modular/modules/iframe-widget.tsx')
    expect(src).toContain('X-Frame-Options') // 锚点：失败态仍在
    const openCls = classOf(src, '新标签打开', 'a')
    const retryCls = classOf(src, '再试一次', 'Button')
    expect(v44(openCls), '新标签打开竖向 44px').toBe(true)
    expect(v44(retryCls), '再试一次竖向 44px').toBe(true)
  })
  it('quick-search-widget 提交图标按钮 ≥44×44px', () => {
    const src = read('src/components/modular/modules/quick-search-widget.tsx')
    const cls = classOf(src, 'type="submit"', 'button')
    expect(v44(cls), '提交按钮竖向 44px').toBe(true)
    expect(h44(cls), '提交按钮横向 44px').toBe(true)
  })
})

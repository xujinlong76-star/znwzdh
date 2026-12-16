/**
 * 移动端触控扩区（W45x 续派）：DIY 区块检查器与文件夹卡片按钮达 44px。
 *
 * 规范：触控目标 ≥44×44px（min-h-11 / h-11 / min-w-11 / w-11）。
 * 本守卫占语义结构：这两个文件里的每个 <button> 开标签都必须带 44px 类，
 * 不钉死单个 testid 字面量（宽度预设用模板 testid，模板字面量不出现成品串）。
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

/** 取所有 <button> 开标签：扫到 JSX 标签真正结束的 '>'（跳过属性里的 => 箭头与字符串/模板） */
function buttonTags(src: string): string[] {
  const out: string[] = []
  let i = 0
  while ((i = src.indexOf('<button', i)) !== -1) {
    const prev = i > 0 ? src[i - 1] : ' '
    if (/[\w-]/.test(prev)) { i += 7; continue }
    let j = i + 7, depth = 0, quote: string | null = null
    for (; j < src.length; j++) {
      const ch = src[j]
      if (quote) { if (ch === quote && src[j - 1] !== '\\') quote = null; continue }
      if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue }
      if (ch === '{') { depth++; continue }
      if (ch === '}') { depth = Math.max(0, depth - 1); continue }
      if (ch === '>' && depth === 0) break
    }
    out.push(src.slice(i, j + 1))
    i = j + 1
  }
  return out
}

/** 解析开标签 className：竖向（min-h-* / h-*）任一处 ≥11（2.75rem=44px）即竖达标 */
function vertical44(tag: string): boolean {
  if (/min-h-\[44px\]|(?<![\w-])h-\[44px\]/.test(tag)) return true
  const m = tag.match(/(?:min-h|(?<![\w-])h)-(\d+(?:\.\d+)?)(?!\d)/)
  return !!m && Number(m[1]) >= 11
}
/** 图标按钮（带 aria-label、正文无文字）还需横向 ≥44px */
function horizontal44(tag: string): boolean {
  if (/min-w-\[44px\]|(?<![\w-])w-\[44px\]/.test(tag)) return true
  const m = tag.match(/(?:min-w|(?<![\w-])w)-(\d+(?:\.\d+)?)(?!\d)/)
  return !!m && Number(m[1]) >= 11
}
/** 判断是不是纯图标按钮：开标签后有 aria-label，且标签内没有中文/英文可见文本子节点（简化：标签自带 aria-label 即按图标按钮要求横向） */
function isIconButton(tag: string): boolean {
  return /aria-label=/.test(tag)
}

describe('DIY 触控扩区 44px', () => {
  it('bento-block-inspector：每个 button 都有 ≥44px 触控区', () => {
    const src = read('src/components/diy/bento-block-inspector.tsx')
    const tags = buttonTags(src)
    expect(tags.length).toBeGreaterThan(0)
    for (const tag of tags) { expect(vertical44(tag), tag.slice(0, 160)).toBe(true); if (isIconButton(tag)) expect(horizontal44(tag), 'icon ' + tag.slice(0, 160)).toBe(true) }
  })
  it('bento-folder-card：每个 button 都有 ≥44px 触控区', () => {
    const src = read('src/components/diy/bento-folder-card.tsx')
    const tags = buttonTags(src)
    expect(tags.length).toBeGreaterThan(0)
    for (const tag of tags) { expect(vertical44(tag), tag.slice(0, 160)).toBe(true); if (isIconButton(tag)) expect(horizontal44(tag), 'icon ' + tag.slice(0, 160)).toBe(true) }
  })
})

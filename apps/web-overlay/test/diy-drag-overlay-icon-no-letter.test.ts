/**
 * DIY 拖拽叠层徽章：字母兜底已换真图标（William 红线）。
 *
 * diy-drag-kit.tsx 的 DragOverlay 徽章曾渲染
 * `(activeCard.title || '?').slice(0, 1)` 首字母色块；现约定真实 favicon 优先、
 * 无图或加载失败换 lucide 图标（Folder / Globe），绝不留字母。
 *
 * 本守卫钉死该不变量（占语义结构，不钉字面量）：
 * - 字母渲染模式（title 首字母切片 + '?' 兜底）已消失；
 * - DiyDragOverlayIcon 组件在位且被叠层徽章调用；
 * - favicon 优先锚点（<img> + state 式 onError 兜底）在位；
 * - lucide Folder / Globe import 在位。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
/** overlay 与 apps/web 两份布局下都指向包根 */
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

const KIT = 'src/components/diy/diy-drag-kit.tsx'

describe('DIY 拖拽叠层徽章不留字母（William 红线）', () => {
  it('叠层徽章不再渲染 title 首字母或 “?” 兜底', () => {
    const kit = read(KIT)
    // 首字母切片渲染模式消失（叠层徽章是唯一渲染 activeCard.title 首字符的位置）
    expect(kit).not.toContain('.slice(0, 1)')
    expect(kit).not.toContain("(activeCard.title || '?')")
    expect(kit).not.toContain("title || '?'")
  })

  it('DiyDragOverlayIcon 组件在位且被叠层徽章调用', () => {
    const kit = read(KIT)
    expect(kit).toContain('function DiyDragOverlayIcon')
    // 调用点：把 activeCard.icon / nodeKind 交给图标组件，而不是内联字母
    expect(kit).toContain('<DiyDragOverlayIcon icon={activeCard.icon} nodeKind={activeCard.nodeKind} />')
  })

  it('favicon 优先：<img> + state 式 onError 兜底在位', () => {
    const kit = read(KIT)
    expect(kit).toContain('const [imgFailed, setImgFailed] = useState(false)')
    expect(kit).toContain('onError={() => setImgFailed(true)}')
    // 渲染分支：有 src 且未失败才走 <img>，否则落到 lucide 图标
    expect(kit).toContain('showImg ? (')
    expect(kit).toContain('<img')
    expect(kit).toContain('src={src}')
  })

  it('lucide Folder / Globe 兜底 import 在位', () => {
    const kit = read(KIT)
    expect(kit).toContain('from \'lucide-react\'')
    expect(kit).toContain('Folder')
    expect(kit).toContain('Globe')
    // 兜底分支：folder 走 Folder，site 无图走 Globe
    expect(kit).toContain('<Folder')
    expect(kit).toContain('<Globe')
  })

  it('folder 卡不取 favicon（强制 undefined src）', () => {
    const kit = read(KIT)
    expect(kit).toContain('const isFolder = (nodeKind ?? \'site\') === \'folder\'')
    expect(kit).toContain('const src = isFolder ? undefined : icon')
  })
})

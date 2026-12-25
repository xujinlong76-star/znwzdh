// W977：390px 单列下 navigation-card-variants Bento 变体微标签行防折行守卫（W891 K3）。
// 根因：BentoTileItemView 底部 .nav-site-tags 使用 flex-wrap 且标签无 max-w/truncate，
// 长标签折成 2 视觉行、标签行高 46px 撑高卡片（实测 140.25px）。
import { describe, expect, it } from "vitest"
import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayPath(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)]
  const hit = candidates.find(
    (p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p),
  )
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel)
  return hit
}

const REL = "src/components/navigation-card-variants.tsx"
const VARIANTS = overlayPath(REL)
const ANCHOR = "function BentoTileItemView("

function bentoTileTagBlock(): string {
  const src = readFileSync(VARIANTS, "utf8")
  const start = src.indexOf(ANCHOR)
  expect(start, "缺少 BentoTileItemView 锚点").toBeGreaterThan(-1)
  const next = src.indexOf("function GlassDockItemView(", start)
  expect(next, "缺少 BentoTileItemView 结束锚点").toBeGreaterThan(start)
  const branch = src.slice(start, next)
  const tagAnchor = "nav-site-tags"
  const pos = branch.indexOf(tagAnchor)
  expect(pos, "缺少 Bento 变体 nav-site-tags 锚点").toBeGreaterThan(-1)
  return branch.slice(Math.max(0, pos - 60), pos + 900)
}

describe("W977 390px Bento 变体标签行防折行守卫", () => {
  it("Bento 变体标签容器单行不折行且裁剪溢出", () => {
    const block = bentoTileTagBlock()
    const pos = block.indexOf("nav-site-tags")
    expect(pos, "缺少 nav-site-tags 锚点").toBeGreaterThan(-1)
    const container = block.slice(pos - 40, pos + 160)
    expect(container).toMatch(/className="[^"]*\bmin-w-0\b[^"]*"/)
    expect(container).toMatch(/className="[^"]*\bflex-nowrap\b[^"]*"/)
    expect(container).toMatch(/className="[^"]*\boverflow-hidden\b[^"]*"/)
    expect(container).not.toMatch(/className="[^"]*\bflex-wrap\b[^"]*"/)
  })

  it("Bento 变体标签单枚截断且不可压缩", () => {
    const block = bentoTileTagBlock()
    expect(block).toMatch(/item\.tags\.slice\(0,\s*2\)/)
    expect(block).toMatch(/className="[^"]*max-w-\[96px\][^"]*\bshrink-0\b[^"]*\btruncate\b[^"]*"/)
  })

  it("overlay 与 apps/web 运行镜像逐字节一致", () => {
    const overlaySrc = readFileSync(overlayPath(REL))
    const webMirror = resolve(dirname(dirname(dirname(overlayPath(REL)))), "..", "web", REL)
    expect(existsSync(webMirror), "缺少运行镜像 " + webMirror).toBe(true)
    expect(readFileSync(webMirror).equals(overlaySrc)).toBe(true)
  })
})

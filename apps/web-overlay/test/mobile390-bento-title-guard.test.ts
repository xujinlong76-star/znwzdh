// W960：390px 单列下 Bento 标题行防 wrap 挤压守卫（W891 K1）。
// 根因：Bento 标题行父容器 flex-wrap 且 h3 无 min-w-0/flex-1，长标题独占一行、
// 徽标折到第二行，标题行高 45px > 28px（实测卡片被撑至 119px）。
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

const REL = "src/components/navigation-card.tsx"
const CARD = overlayPath(REL)
const BENTO_ANCHOR = "if (bentoSpan === '2x1' || bentoSpan === '2x2') {"

function bentoTitleBlock(): string {
  const src = readFileSync(CARD, "utf8")
  const start = src.indexOf(BENTO_ANCHOR)
  expect(start, "缺少 Bento 分支锚点").toBeGreaterThan(-1)
  const next = src.indexOf("const normalizedDisplayMode", start)
  expect(next, "缺少 Bento 分支结束锚点").toBeGreaterThan(start)
  const branch = src.slice(start, next)
  const titleAnchor = "<h3 className="
  const h3Pos = branch.indexOf(titleAnchor)
  expect(h3Pos, "缺少 Bento h3 锚点").toBeGreaterThan(-1)
  return branch.slice(Math.max(0, h3Pos - 220), h3Pos + 320)
}

describe("W960 390px Bento 标题行防 wrap 挤压守卫", () => {
  it("标题行父容器单行且收缩不撑高", () => {
    const block = bentoTitleBlock()
    expect(block).toMatch(/className="[^"]*\bmin-w-0\b[^"]*\bitems-center\b[^"]*"/)
    expect(block).not.toMatch(/className="[^"]*\bflex-wrap\b[^"]*"/)
  })

  it("Bento h3 具备 min-w-0 / flex-1 / truncate 单行省略", () => {
    const block = bentoTitleBlock()
    const h3Pos = block.indexOf("<h3 className=")
    expect(h3Pos, "缺少 h3 锚点").toBeGreaterThan(-1)
    const h3 = block.slice(h3Pos, h3Pos + 220)
    expect(h3).toMatch(/\bmin-w-0\b/)
    expect(h3).toMatch(/\bflex-1\b/)
    expect(h3).toMatch(/\btruncate\b/)
  })

  it("标题同行徽标不可被挤压", () => {
    const block = bentoTitleBlock()
    expect(block).toMatch(/className="[^"]*\bshrink-0\b[^"]*rounded-md[^"]*"/)
  })

  it("overlay 与 apps/web 运行镜像逐字节一致", () => {
    const overlaySrc = readFileSync(overlayPath(REL))
    const webMirror = resolve(dirname(dirname(dirname(overlayPath(REL)))), "..", "web", REL)
    expect(existsSync(webMirror), "缺少运行镜像 " + webMirror).toBe(true)
    expect(readFileSync(webMirror).equals(overlaySrc)).toBe(true)
  })
})
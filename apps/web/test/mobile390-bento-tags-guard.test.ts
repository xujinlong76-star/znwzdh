// W947：390px 单列下 Bento 卡片标签防折行守卫（W891 K3）。
// 根因：Bento 分支 .nav-site-tags 用 flex-wrap 且无 max-w/truncate、标签上限 3~4 枚，
// 390px 下长标签折成 2 行并纵向撑高卡片（实测标签行 44px、卡片 152px、标签 2 视觉行）。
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

function bentoBranch(): string {
  const src = readFileSync(CARD, "utf8")
  const start = src.indexOf(BENTO_ANCHOR)
  expect(start, "缺少 Bento 分支锚点").toBeGreaterThan(-1)
  const next = src.indexOf("const normalizedDisplayMode", start)
  expect(next, "缺少 Bento 分支结束锚点").toBeGreaterThan(start)
  return src.slice(start, next)
}

describe("W947 390px Bento 标签单行守卫", () => {
  it("Bento 标签容器单行不折行且裁剪溢出", () => {
    const branch = bentoBranch()
    const tagAnchor = "nav-site-tags"
    const pos = branch.indexOf(tagAnchor)
    expect(pos, "缺少 Bento nav-site-tags 锚点").toBeGreaterThan(-1)
    const container = branch.slice(pos - 40, pos + 220)
    expect(container).toMatch(/class(?:Name)?="[^"]*\bmin-w-0\b[^"]*"/)
    expect(container).toMatch(/class(?:Name)?="[^"]*\bflex-nowrap\b[^"]*"/)
    expect(container).toMatch(/class(?:Name)?="[^"]*\boverflow-hidden\b[^"]*"/)
    expect(container).not.toMatch(/class(?:Name)?="[^"]*\bflex-wrap\b[^"]*"/)
  })

  it("Bento 标签上限两枚且单枚截断", () => {
    const branch = bentoBranch()
    expect(branch).toMatch(/item\.tags\?\.slice\(0,\s*2\)/)
    expect(branch).toMatch(/class(?:Name)?="[^"]*max-w-\[96px\][^"]*\bshrink-0\b[^"]*\btruncate\b[^"]*"/)
  })

  it("overlay 与 apps/web 运行镜像逐字节一致", () => {
    const overlaySrc = readFileSync(overlayPath(REL))
    const webMirror = resolve(dirname(dirname(dirname(overlayPath(REL)))), "..", "web", REL)
    expect(existsSync(webMirror), "缺少运行镜像 " + webMirror).toBe(true)
    expect(readFileSync(webMirror).equals(overlaySrc)).toBe(true)
  })
})

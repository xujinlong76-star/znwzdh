// W897：390px 详情页 hero 长标题/长 URL 横向溢出守卫。
// 根因：flex-col + items-start 下 hero 文本列未设 w-full，宽度变成 max-content；
// h1 无 max-w-full + break-words 时长无空格标题撑破 390px 视口（实测 right=762px）。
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

const DETAIL = overlayPath("src/components/site-detail-view.tsx")
const REL = "src/components/site-detail-view.tsx"

describe("W897 390px 详情页 hero 横向溢出守卫", () => {
  it("hero 文本列在纵向布局下显式占满宽度（w-full）", () => {
    const src = readFileSync(DETAIL, "utf8")
    const anchor = "export function SiteDetailView("
    expect(src.indexOf(anchor), "缺少 SiteDetailView 锚点").toBeGreaterThan(-1)
    const body = src.slice(src.indexOf(anchor))
    expect(body).toMatch(/className="[^"]*\bw-full\b[^"]*\bflex-1\b[^"]*\bmin-w-0\b[^"]*"/)
  })

  it("详情 h1 具备 max-w-full 与 break-words 断词保护", () => {
    const src = readFileSync(DETAIL, "utf8")
    const anchor = "<h1 className="
    const pos = src.indexOf(anchor)
    expect(pos, "缺少 h1 锚点").toBeGreaterThan(-1)
    const h1 = src.slice(pos, pos + 260)
    expect(h1).toMatch(/max-w-full/)
    expect(h1).toMatch(/break-words/)
  })

  it("overlay 与 apps/web 运行镜像逐字节一致", () => {
    const overlaySrc = readFileSync(overlayPath(REL))
    const webMirror = resolve(dirname(dirname(dirname(overlayPath(REL)))), "..", "web", REL)
    expect(existsSync(webMirror), "缺少运行镜像 " + webMirror).toBe(true)
    expect(readFileSync(webMirror).equals(overlaySrc)).toBe(true)
  })
})

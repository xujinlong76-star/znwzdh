import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p))
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel)
  return readFileSync(hit, "utf8")
}

describe("PWA: theme-color 与 manifest.theme_color 同源", () => {
  it("layout 浅色 meta 跟随后台 appearance.themeColor，默认 #ffffff", () => {
    const layout = overlaySource("src/app/layout.tsx")
    expect(layout).toContain("themeColor: settings.appearance.themeColor")
    expect(layout).toContain("export async function generateViewport(): Promise<Viewport>")
    expect(layout).toContain("color: themeColor ?? '#ffffff'")
    expect(layout).toContain("color: '#090d16'")
    // 静态 viewport 导出会让 meta 与后台配置分裂，不得回潮
    expect(layout).not.toContain("export const viewport")
  })

  it("manifest 默认主题色与 meta/background 同为 #ffffff，不再分裂为品牌蓝", () => {
    const manifest = overlaySource("src/app/manifest.ts")
    expect(manifest).toContain("theme_color: settings.appearance.themeColor ?? '#ffffff'")
    expect(manifest).toContain("background_color: '#ffffff'")
    expect(manifest).not.toContain("#378ADD")
  })
})

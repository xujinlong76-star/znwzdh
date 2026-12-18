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

describe("插件市场排版：展板背景工具类", () => {
  it("globals.css 提供 market-hero（浅色 + 深色两套）", () => {
    const css = overlaySource("src/styles/globals.css")
    expect(css).toContain(".market-hero")
    expect(css).toContain(".dark .market-hero")
  })

  it("globals.css 显式声明市场子树扫描源（否则排版类不进产物 CSS）", () => {
    const css = overlaySource("src/styles/globals.css")
    expect(css).toContain("@source '../app/marketplace/**/*.{js,ts,jsx,tsx,mdx}'")
    expect(css).toContain("@source '../components/plugins/**/*.{js,ts,jsx,tsx,mdx}'")
  })

  it("市场各页面展板统一使用 market-hero", () => {
    const pages = [
      // Batch E 后市场首页是「服务端壳 + PluginMarketBoard 岛」，展板在岛里
      "src/components/plugin-market-board.tsx",
      "src/app/marketplace/installed/page.tsx",
      "src/app/marketplace/mine/page.tsx",
      "src/app/marketplace/import/page.tsx",
      "src/app/marketplace/author/[key]/author-plugins-view.tsx",
    ]
    for (const p of pages) {
      expect(overlaySource(p)).toContain("market-hero")
    }
  })
})

describe("插件市场排版：卡片与列表细节", () => {
  it("卡片按插件类型给图标底座上色", () => {
    const card = overlaySource("src/components/plugins/plugin-card.tsx")
    expect(card).toContain("kindTileClass")
    expect(card).toContain("bg-sky-500/10")
    expect(card).toContain("bg-violet-500/10")
    expect(card).toContain("bg-amber-500/10")
  })

  it("列表加载态用骨架屏，不再是居中转圈", () => {
    const page = overlaySource("src/components/plugin-market-board.tsx")
    expect(page).toContain("animate-pulse")
    expect(page).toContain("正在加载插件市场")
  })

  it("宽屏才切到四列（2xl 变体在本仓库不生成，改用任意断点 + 重要标记）", () => {
    const page = overlaySource("src/components/plugin-market-board.tsx")
    expect(page).toContain("min-[1536px]:grid-cols-4!")
    expect(page).not.toContain("2xl:grid-cols")
  })

  it("详情页 OG 卡片带装饰光斑（构图在共享卡片里）", () => {
    // 构图本体已抽到 lib/seo/og-card.tsx，五类页面共用；详情页只负责取数与文案
    const og = overlaySource("src/lib/seo/og-card.tsx")
    expect(og).toContain("position: 'absolute'")
    expect(og).toContain("borderRadius: 999")
  })

  it("市场首页按 API 单页上限分页取全，不能写会被截断的 limit=1000", () => {
    const page = overlaySource("src/app/marketplace/page.tsx")
    // 深测 1217：种子条数按视图分档（筛选视图 24 / 默认 120），import 多了
    // marketSeedLimitForView；断言按新行为改写，分页取全的意图不变。
    expect(page).toContain("MARKET_LIST_PAGE_SIZE, marketSeedLimitForView, planMarketSeedBlocks } from '@/lib/market-seed-plan'")
    expect(page).toContain("loadMarketPluginList")
    expect(page).not.toContain("set('limit', '1000')")
  })
})

/**
 * 钩子声明顺序守卫。
 *
 * 2026-11-09 事故：给搜索框加 150ms 防抖时，把 `activeTopicId` 的 useMemo
 * 插到了 `const [q, setQ] = useState('')` 前面，浏览器与 SSR 双端直接
 * `ReferenceError: Cannot access 'q' before initialization`，整页被
 * error.tsx 接走（页面仍返回 200，只有渲染树是空的——普通 smoke 测不出来）。
 *
 * 这里只钉住「先声明后使用」这一条，不做通用 AST 分析：可读、不会误报。
 */
describe("PluginMarketBoard：状态声明的顺序", () => {
  const src = overlaySource("src/components/plugin-market-board.tsx")

  it("q 的 useState 声明在 resolveActiveTopicId 之前", () => {
    const qDecl = src.indexOf("const [q, setQ] = useState")
    const topicUse = src.indexOf("resolveActiveTopicId(kind, q, sort)")
    expect(qDecl).toBeGreaterThan(-1)
    expect(topicUse).toBeGreaterThan(-1)
    expect(qDecl).toBeLessThan(topicUse)
  })

  it("防抖用的 qInput 与生效值 q 都保持独立状态", () => {
    // 2026-11-17 按新行为改写（E2E 2/2 回归）：搜索框改为非受控输入，
    // qInput 改由服务端传入的 initialQ 初始化；回车读 DOM 实时值而非
    // state——水合前敲的字还没进 state，读 state 会是空串，地址栏迟迟没有 ?q=。
    expect(src).toContain("const [qInput, setQInput] = useState(initialQ)")
    expect(src).toContain("setQ((searchInputRef.current?.value ?? qInput).trim())")
    expect(src).toContain("}, 150)")
  })

  it("搜索框是非受控输入 + 原生 form 兜底，水合前回车不丢", () => {
    // 2026-11-17（E2E 2/2 回归）：受控输入在水合时会把水合前敲的字按
    // state（''）抹掉，回车也因处理器尚未挂载而丢失。非受控输入的 DOM 值
    // 水合不碰；原生 form 让水合前的回车直接提交到 /marketplace?q=…。
    expect(src).toContain("defaultValue={initialQ}")
    expect(src).toContain('action="/marketplace"')
    expect(src).toContain('method="get"')
  })
})

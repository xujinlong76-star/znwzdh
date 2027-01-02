/**
 * 详情页 KNN 推荐卡站内入口守卫（2026-11-15 03:22 轮，UX #7）。
 *
 * 根因：详情页「向量图谱相似站点推荐 (KNN)」卡片此前整卡只有一个外站
 * `<a href={safeHref(s.url)} target="_blank">`，点卡片直接跳外站；想先看
 * 本站收录的简介、巡检健康、平替再决定去不去，只能后退重进。同页上方的
 * 「同分类站点」区却是站内 Link + 独立外链图标，两处行为不一致。
 *
 * 与同分类区一致：主链用 siteDetailPath（slug 优先、缺失回退 id），外链
 * 保留独立图标与可访问名称。详情挂载不另报点击，只有出站时才上报。
 *
 * 路径用仓库根相对定位：本文件经 mirror:web 在 apps/web 与
 * apps/web-overlay 双份存放，两边跑同一份断言。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')
const WEB_ROOT = resolve(REPO_ROOT, 'apps', 'web')
const OVERLAY_ROOT = resolve(REPO_ROOT, 'apps', 'web-overlay')
const REL = 'src/components/site-detail-view.tsx'

// 同分类区也用 siteDetailPath(s)，整文件搜索会在 KNN 主链被删时假绿。
function knnCard(src: string): string {
  const card = src.match(/\bsimilar\.map\(\s*\(s\)\s*=>\s*\(([\s\S]*?)\)\s*\)\s*\}/)?.[1]
  if (!card) throw new Error('未找到 similar.map 的 KNN 卡片')
  return card
}

describe('详情页 KNN 推荐卡：主链进站内详情，外链保留为小图标', () => {
  for (const [name, root] of [
    ['apps/web', WEB_ROOT],
    ['apps/web-overlay', OVERLAY_ROOT],
  ] as const) {
    const src = readFileSync(resolve(root, REL), 'utf8')

    it(`${name}：KNN 卡含站内详情内链`, () => {
      const link = knnCard(src).match(/<Link\b[^>]*>[\s\S]*?<\/Link>/)?.[0]
      expect(link).toMatch(/<Link\b[^>]*\bhref\s*=\s*\{\s*siteDetailPath\(\s*s\s*\)\s*\}/)
      expect(link).toMatch(/>\s*\{\s*s\.title\s*\}\s*</)
    })

    it(`${name}：KNN 卡保留独立外链图标按钮`, () => {
      const outbound = knnCard(src).match(/<SiteOutboundLink\b([^>]*)>([\s\S]*?)<\/SiteOutboundLink>/)
      expect(outbound?.[1]).toMatch(/\bhref\s*=\s*\{\s*safeHref\(\s*s\.url\s*\)\s*\}/)
      expect(outbound?.[1]).toContain('ariaLabel={`访问 ${s.title} 官网`}')
      expect(outbound?.[2]).toMatch(/<ExternalLink\b/)
    })

    it(`${name}：KNN 卡不再是整卡外链`, () => {
      const card = knnCard(src)
      expect(card).not.toMatch(/<a\b/)
      expect(card).toMatch(/<\/Link>\s*<SiteOutboundLink\b/)
      expect(card.match(/<SiteOutboundLink\b/g)).toHaveLength(1)
    })

    it(`${name}：详情页挂载不上报、出站点击才上报（不重复计数）`, () => {
      // A8：reportClick 只在出站点击 handler reportVisit 内调用一次，
      // 挂载 effect 不上报，/hot → 详情仍是唯一一次挂载期上报。
      expect(src.match(/reportClick\(/g)).toHaveLength(1)
      expect(src).toContain('const reportVisit =')
    })
  }
})

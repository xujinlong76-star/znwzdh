/**
 * /videos/player 首屏载荷守卫（任务 D）：
 *  - page.tsx 只下发单条 initialVideo + favicon 字符串，不再把整棵导航树传给客户端；
 *  - lazy 包装换成新 props 契约，siteData/navigationData 整条删除；
 *  - 新守卫写法照 submit-category-projection.test.ts:101-105，断具体新名字，
 *    不许 not.toContain 糊过去。
 *
 * 变异证明：
 *  1) 把 initialVideo 初值改回 null → 首帧断言红；
 *  2) 把 navigationData={navigationData} 加回 lazy 调用 → 本守卫红。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

describe('/videos/player 首帧单条视频 props 守卫', () => {
  it('page.tsx 只传 initialVideo，不出现 navigationData={navigationData}', () => {
    const page = read('src/app/videos/player/page.tsx')
    expect(page).toContain('locateInitial')
    expect(page).toContain('initialVideo={initialVideo}')
    expect(page).toContain('faviconUrl={faviconUrl}')
    expect(page).not.toContain('navigationData={navigationData}')
  })

  it('lazy 包装只接受新 props，siteData 整条删除', () => {
    const lazy = read('src/app/videos/player/video-player-lazy.tsx')
    expect(lazy).toContain('initialVideo: NavigationSubItem | null')
    expect(lazy).toContain('faviconUrl?: string')
    expect(lazy).not.toContain('siteData')
    expect(lazy).not.toContain('navigationData')
  })

  it('播放器首帧 selectedVideo 初值来自 initialVideo（不是 null）', () => {
    const player = read('src/components/video-player-page.tsx')
    expect(player).toContain('useState<NavigationSubItem | null>(initialVideo)')
  })

  it('历史项点击走 onSelectVideoById(h.videoId)，不再把索引条目塞进 selectedVideo', () => {
    const panel = read('src/components/video-player-side-panel.tsx')
    expect(panel).toContain('onSelectVideoById: (id: string) => void')
    expect(panel).toContain('onSelectVideoById(h.videoId)')
    expect(panel).not.toContain('allVideos.find(v => v.id === h.videoId)')
    expect(panel).not.toContain('setSelectedVideo')
    const player = read('src/components/video-player-page.tsx')
    expect(player).toContain('allVideos={playlistItems}')
    // 词边界正则：只钉 allVideos prop 这一行——文件里别处有合法的 `as never`
    //（:1676 navigationData），全文件匹配会误伤，故先定位该 prop 行再逐个断言形态。
    // 原 not.toContain('allVideos={playlistItems as unknown') 是子串，多空格/换词即逃逸。
    const allVideosProp = player.split(/\r?\n/).find((line) => /^\s*allVideos=/.test(line)) ?? ''
    expect(allVideosProp).not.toMatch(/\bas\s+unknown\s+as\b/)
    expect(allVideosProp).not.toMatch(/\bas\s+never\b/)
    expect(allVideosProp).not.toMatch(/\bas\s+any\b/)
    // 正向断言：把「必须删掉」变成「必须换成什么」。
    expect(player).toContain('const relatedVideos = useMemo<PlaylistIndexItem[]>')
    expect(player).toContain('void loadVideoDetail(id).then((full) => { if (full) handleSelectVideo(full) })')
  })

  it('相关推荐用索引选候选、点击走 loadVideoDetail，不把索引喂给 getRelatedVideos', () => {
    const player = read('src/components/video-player-page.tsx')
    expect(player).toContain('extractTechKeywords')
    expect(player).toContain('computeJaccardSimilarity')
    expect(player).toContain('onClick={() => void selectByIndexItem(rel)}')
    expect(player).not.toContain('getRelatedVideos(selectedVideo')
    // 词边界：多空格也逃不掉（原 not.toContain('as unknown as') 会被双空格绕过）。
    expect(player).not.toMatch(/\bas\s+unknown\s+as\b/)
  })

  it('本地 API 新增 id= / view=index opt-in，默认形状不动', () => {
    const route = read('src/app/api/videos/route.ts')
    expect(route).toContain("searchParams.get('id')")
    expect(route).toContain("searchParams.get('view') === 'index'")
    expect(route).toContain('hasVideoConfig')
  })
});

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { STATIC_PATHS } from '../src/lib/seo/sitemap-entries'
import { countVisibleVideos } from '../src/lib/video-count'

/**
 * I4 收录策略。
 *
 * 2026-10-22 决策（视频库仍是占位内容 → noindex,follow 且移出 sitemap）：
 * **该决策的判据已经不成立**——库内 video_items 实测 5578 条真实内容（含
 * platform / duration_sec / quality_score），不是占位；而且视频与站点详情页
 * 长期互无联动（查 Docker 站点看不到 Docker 教程），属于内容孤岛。
 * 因此 2026-10-31 改判：
 * - /videos **可索引**（index:true），并进 sitemap 静态页；
 * - /submit 保持可索引但不进 sitemap；
 * - /graph 保留收录，并补静态说明作为可读正文。
 *
 * 这几条都是「读源码才能发现」的静默回归：sitemap 里多/少一条、metadata
 * 少一行 robots，运行时审计不会主动报错，所以在这里锁住。
 * 改判必须连测试一起改——否则就是「把策略改了、守卫还在防旧策略」。
 */
describe('I4 收录策略', () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

  it('sitemap 静态页含 /videos，但不含 /submit', () => {
    // /videos 改判为可索引（见文件头），必须真的出现在静态清单里，
    // 否则爬虫从 sitemap 发现不了这一批 5578 条视频内容。
    expect(STATIC_PATHS as readonly string[]).toContain('/videos')
    // /submit 是提交入口（一次性动作页），进 sitemap 只会浪费抓取预算
    expect(STATIC_PATHS as readonly string[]).not.toContain('/submit')
  })

  it('/videos 有真实视频才 index:true，空目录降级壳 noindex（#844）', () => {
    const page = read('../src/app/videos/page.tsx')
    // 正常口径不变（有内容可索引）；空目录时 index 随 hasVideos 落 false，
    // 与 /brief、/scenes、#873 列表页降级 noindex 统一，不喂薄壳进索引。
    expect(page).toMatch(/robots:\s*\{\s*index:\s*hasVideos,\s*follow:\s*true\s*\}/)
    expect(page).toContain('countVisibleVideos(navigationData.navigationItems')
    // 判定口径本身：空树/全停用为 0（noindex），有一条可见视频即 >0（index）
    expect(countVisibleVideos([])).toBe(0)
    expect(
      countVisibleVideos([
        { id: 'c', title: 'c', enabled: false, items: [{ id: 'v', title: 'v', url: 'https://x' }] },
      ] as never),
    ).toBe(0)
    expect(
      countVisibleVideos([
        { id: 'c', title: 'c', items: [{ id: 'v', title: 'v', url: 'https://x' }] },
      ] as never),
    ).toBe(1)
  })

  it('/similar/[domain] 零命中真 404，有命中保持可索引', () => {
    // 任意域名都能拼出 /similar/<domain>；旧口径零命中只 noindex 仍回
    // 200 薄壳，是无限软 404 空间（2026-12-22 深扫 P1）。新口径零命中
    // notFound（真状态码由 proxy 存在性闸承担，见 similar-soft404 守卫），
    // 不再需要 noindex 薄壳标记；本断言随新行为改写，守卫意图不变：
    // 零命中不得成为可索引薄页。
    const page = read('../src/app/similar/[domain]/page.tsx')
    expect(page).toContain('report.items.length === 0) notFound()')
    expect(page).not.toContain('count === 0 ? { robots:')
    // canonical 仍自指：收敛别名变体，有命中时保持可索引
    expect(page).toContain('alternates: { canonical }')
  })

  it('作者页与公开分享页降级壳 noindex,follow，正常态不误伤', () => {
    // 三态 probe 的 failed 分支是通用标题降级壳：此前漏 robots，
    // 中枢抖动时会被当真实页收录（作者页还在 sitemap 里）。
    // 与 #869 详情页降级口径统一；每文件只许一处 index:false，
    // 锁住正常态不被顺手改成 noindex。
    // pub/compare 页另有一处条件态：ok 态 0 站点薄页 ...(count === 0 ? { robots: noindex } : {})，
    // 有条目时自动消失，不是正常态误伤，故两文件允许 2 处且第二处必须是条件式。
    for (const [path, allowed] of [
      ['../src/app/marketplace/author/[key]/page.tsx', 1],
      ['../src/app/pub/[slug]/page.tsx', 2],
      ['../src/app/pub/compare/[slug]/page.tsx', 2],
    ] as const) {
      const page = read(path)
      const failed = page.slice(page.indexOf("probe.status === 'failed'"))
      expect(failed).toMatch(/robots:\s*\{\s*index:\s*false,\s*follow:\s*true\s*\}/)
      expect(page.match(/index:\s*false/g)).toHaveLength(allowed)
      if (allowed === 2) expect(page).toMatch(/count === 0 \? \{ robots: \{ index: false, follow: true \} \} : \{\}/)
    }
  })

  it('/graph 补静态说明且保持可索引', () => {
    const page = read('../src/app/graph/page.tsx')
    expect(page).toContain('如何读这张图谱')
    expect(page).toContain('平替候选')
    expect(page).toContain('生态链路')
    expect(page).toContain('键盘漫游')
    expect(page).not.toMatch(/index:\s*false/)
  })

  it('/similar 平替承接页进 sitemap，?q= 变体 noindex 且 canonical 归一', () => {
    // #844（2026-12-17）：无参 /similar 是平替词簇唯一可索引承接页，
    // 必须进 STATIC_PATHS；?q= 变体随查询词无限生成，与 /search 同口径
    // noindex,follow，canonical/og:url 恒 /similar，不随 q 自指。
    expect(STATIC_PATHS as readonly string[]).toContain('/similar')
    const page = read('../src/app/similar/page.tsx')
    expect(page).toMatch(/alternates:\s*\{\s*canonical:\s*'\/similar'\s*\}/)
    // main 实现为条件展开 ...(q ? { robots: noindex } : {})，与本单口径等价
    expect(page).toMatch(/q\s*\?\s*\{\s*robots:\s*\{\s*index:\s*false,\s*follow:\s*true\s*\}\s*\}/)
    expect(page).not.toContain('/similar?q=${encodeURIComponent(q)}')
  })

  it('/vm 变体 canonical 回指首页且不带 noindex（重写服务于 /）', () => {
    const page = read('../src/app/vm/[mode]/page.tsx')
    // 现行实现透传首页 metadata 的 alternates（canonical '/'），不在本文件写死字面量
    expect(page).toMatch(/alternates:\s*base\.alternates/)
    expect(page).not.toMatch(/index:\s*false/)
  })

  it('分类深分页降级时仍 noindex（不把空壳放进索引）', () => {
    const page = read('../src/app/category/[slug]/p/[n]/page.tsx')
    expect(page).toMatch(/robots:\s*\{\s*index:\s*false,\s*follow:\s*true\s*\}/)
    expect(page).not.toContain('!data.degraded ? { robots')
  })


  it('sitemap 静态页含 /similar 平替枢纽，不含查询变体', () => {
    // /similar 无 ?q= 时可索引、canonical 自指（#884），是 P0 平替词簇
    // 承接页，必须进 sitemap 被发现；?q= 变体 noindex，绝不进清单。
    expect(STATIC_PATHS as readonly string[]).toContain('/similar')
    for (const p of STATIC_PATHS) {
      expect(p).not.toContain('?')
      expect(p).not.toContain('/search')
    }
  })
})

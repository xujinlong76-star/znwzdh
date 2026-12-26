/**
 * 数据管理页（/admin/data，DEV_BACKLOG A9）的守卫。
 *
 * 锁住三件事：
 *   1. 灌入判定是纯函数、可枚举：0 = 空、(0, 基线) = 低于基线、≥ 基线 = 已灌入。
 *   2. 基线数字不是拍脑袋的：每次跑测试都重数一遍仓库事实源——
 *      navigation.json（393 站 / 57 二级 / 14 一级）与 videos.json（2265 条）。
 *      仓库扩容时这里会先红，提醒人同步改基线，而不是页面悄悄拿旧数比较。
 *      2026-11-15 T5 元宝收录：新增「AI 搜索」二级与元宝搜索一站。
 *      2026-11-15 卸载合集：补 github.com/trending 一站，基线 334→335。
 *      2026-11-16 进化第 89 轮 B 线：补齐「AI 搜索知识」二级 5 站，基线 335→340。
 *      2026-11-16 进化第 92 轮 D 线：补站「编程学习」二级 2 站，基线 340→342。
 *      2026-11-17 进化轮 15:22：补站 U-22（Todoist/Make/Descript/OpusClip/NotebookLM），基线 341→346。
 *      2026-11-18 进化轮 05:22：补站微博（消费生活 > 社交与婚恋），基线 346→347。
 *      2026-11-19 进化轮 16:22：补站 U-08（AI 短剧与漫剧创作：SkyReels/讯飞绘镜），基线 347→349。
 *      2026-11-19 进化轮 19:22：补站 U-08（配色与色板 3 站、编程学习 1 站、在线课程 1 站），基线 349→354。
 *      2026-11-19 进化轮 21:22：补站 U-08（UI 资源素材 1 站、气象与环境 1 站、数字图书馆 2 站、免费短剧 3 站、学习路线 4 站），基线 354→365。
 *      2026-11-19 进化轮 22:22：补站 U-08（影视评分 2 站），基线 365→367。
 *      2026-11-19 进化轮 23:22：补站 U-08（官方文档 2 站），基线 367→369。
 *      2026-11-20 进化轮 00:22：补站 U-08（配色与色板 2 站），基线 369→371。
 *      2026-11-20 进化轮 01:22：补站 U-08（免费短剧：FlexTV/MoboReels 2 站），基线 371→373。
 *      2026-11-20 进化轮 02:22：补站 U-08（问答社区 2 站），基线 373→375。
 *      2026-11-20 进化轮 05:08：补站 U-252（免费短剧：Melolo 1 站），基线 375→376。
 *      2026-11-20 进化轮 05:22：补站 U-08（容器与编排：Rancher 1 站），基线 376→377。
 *      2026-11-20 进化轮 05:22：补站 U-253（容器与编排：Portainer 1 站），基线 377→378。
 *      2026-11-20 进化轮 06:22：补站 U-254（容器与编排：Nomad 1 站），基线 378→379。
 *      2026-11-20 进化轮 08:22：补站 U-08（容器与编排：OpenShift 1 站），基线 379→383。
 *      2026-11-20 进化轮 11:22：补站 U-08（气象与环境：彩云天气；图标与字体：Iconfont；官方文档：Microsoft Learn，3 站），基线 380→383。
 *      2026-11-20 进化轮 21:22：补站 U-288（AI 写作办公：千问办公/WPS 灵犀/豆包工作；智能体与自动化：WorkBuddy/百度搭子，5 站），基线 383→388。
 *      2026-11-26 P0 A 线：新增「创作者分发与变现」二级（爱奇艺号/优酷内容合作平台/抖音创作者中心/快手创作者服务平台，4 站），基线 388→392、二级 48→49。
 *      2026-11-29 P1 清洗切片 3：新增 5 个二级（AI 视频剪辑与编辑、AI 图像编辑、在线设计与图片工具、专业设计软件、网络小说与阅读），二级 53→58、总数仍 392（学习成长 41→49、影音娱乐 16→8）。
 *      2026-11-29 P1 清洗切片 3 收尾：删除空二级 reg-web-novels（影音娱乐「网络小说」，0 站；其 8 站已随切片 3 移入学习成长「网络小说与阅读」），二级 58→57、总数仍 392。
 *      2026-11-30 进化轮 01:22：新增 Adobe Express 背景移除一站（AI 工具 > AI 图像编辑），基线 392→393、二级仍 57。
 *   3. 页面只展示从中枢取回的 live 数：页面源码里不许出现 346/2265 的
 *      字面量（基线只能来自 lib 常量），两个计数端点与三个管理入口必须在位，
 *      冷备导出必须走带 token 的 hubGet（普通 <a href> 带不上 admin token）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  BASELINE_SITES,
  BASELINE_VIDEOS,
  parseBaselineMarker,
  seedStatus,
} from '../src/lib/data-management'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

function overlayJson(rel: string): unknown {
  return JSON.parse(overlaySource(rel)) as unknown
}

function countWhere(node: unknown, pred: (obj: Record<string, unknown>) => boolean): number {
  let n = 0
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) {
      for (const v of x) walk(v)
      return
    }
    if (x && typeof x === 'object') {
      const obj = x as Record<string, unknown>
      if (pred(obj)) n += 1
      for (const v of Object.values(obj)) walk(v)
    }
  }
  walk(node)
  return n
}

const PAGE = overlaySource('src/app/admin/data/page.tsx')

/**
 * 剥掉注释后的源码：页头注释里为了解释基线出处会真的写出 322/2265，
 * 「页面不许出现字面量」的断言必须对它用，否则自己把自己判红
 * （restore-page-guard 同款教训，见 TESTING-CONVENTIONS 第 4 条）。
 */
const CODE_ONLY = PAGE.replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter((line) => !line.trim().startsWith('//') && !line.trim().startsWith('*'))
  .join('\n')

describe('灌入判定 seedStatus', () => {
  it('0 条就是空（一定是漏了导入）', () => {
    expect(seedStatus(0, 298)).toBe('empty')
    expect(seedStatus(-3, 298)).toBe('empty')
    expect(seedStatus(Number.NaN, 298)).toBe('empty')
  })

  it('(0, 基线) 是低于基线，不擅自断言原因', () => {
    expect(seedStatus(1, 298)).toBe('below-baseline')
    expect(seedStatus(84, 298)).toBe('below-baseline')
    expect(seedStatus(297, 298)).toBe('below-baseline')
  })

  it('达到与超过基线都是已灌入（管理员自己加站不报假警）', () => {
    expect(seedStatus(298, 298)).toBe('seeded')
    expect(seedStatus(500, 298)).toBe('seeded')
    expect(seedStatus(2265, 2265)).toBe('seeded')
  })
})

describe('基线数字钉住仓库事实源', () => {
  it('站点基线 = navigation.json 实测（14 一级 / 113 二级 / 1651 站）', () => {
    const nav = overlayJson('src/navsphere/content/navigation.json') as {
      navigationItems: Array<{ subCategories?: unknown[] }>
    }
    const sites = countWhere(nav, (o) => typeof o.href === 'string')
    const subs = nav.navigationItems.reduce(
      (sum, c) => sum + (Array.isArray(c.subCategories) ? c.subCategories.length : 0),
      0,
    )
    expect(nav.navigationItems.length).toBe(14)
    // 2026-11-29 本切片新增 4 个二级：reg-store-building(独立站建站)、reg-food-and-dining(美食与餐饮)、
    // reg-tasks-and-todo(任务管理与待办）、reg-video-platforms(视频平台)，二级 49→53
    // 2026-11-29 P1 清洗切片 3 新增 5 个二级：reg-ai-video-editing(AI 视频剪辑与编辑)、reg-ai-image-editing(AI 图像编辑)、
    // reg-online-design-tools(在线设计与图片工具)、reg-professional-design-software(专业设计软件)、reg-web-novels-reading(网络小说与阅读)，二级 53→58
    // 2026-12-02 分类知名度排名数据入库：激活 4 根（游戏电竞/金融财经/职业招聘/内容创作），
    // 新增 1246 站、下线 4 站，一级 14→18、二级 57→109、站点 393→1636
    // 2026-12-07 注册表重构 19 根→14 根：navigation.json 一级 18→14、二级 109→112（叶重归并入）、站点 1636 不变
    // 2026-12-08 REG-28：ai-safety-and-alignment 补导航入口，二级 112→113、站点 1636 不变（新叶 items 为空）
    // 2026-12-16 删除污染条目 Magician（href 指向博彩站），站点 1636→1635
    // 2026-12-17 收录 Character.AI（对话助手），站点 1635→1636
    // 2026-12-24 国内榜单补录 13 主站，站点 1636→1649
    // 2026-12-26 投稿闭环收录巧手打字通/日历清单，站点 1649→1651
    expect(subs).toBe(113)
    expect(sites).toBe(1651)
    expect(BASELINE_SITES).toBe(1651)
  })

  it('视频基线 = videos.json 实测 2265 条', () => {
    const videos = overlayJson('src/navsphere/content/videos.json') as {
      navigationItems: Array<{
        items?: unknown[]
        subCategories?: Array<{ items?: unknown[] }>
      }>
    }
    // 与生产口径 storage.ts countVideoDocItems 一致：导航分类 items +
    // 子分类 items。旧的 countWhere（bvid / durationSec+title）会漏数
    // YouTube 条目（无 bvid），又会误数 replacementHistory 里的历史记录。
    const items = videos.navigationItems.reduce(
      (sum, c) =>
        sum +
        (c.items?.length || 0) +
        (c.subCategories || []).reduce((s, sub) => s + (sub.items?.length || 0), 0),
      0,
    )
    expect(items).toBe(2265)
    expect(BASELINE_VIDEOS).toBe(2265)
  })
})

describe('数据管理页：结构与端点契约', () => {
  it('是客户端组件，恰好一个 h1「数据管理」', () => {
    expect(PAGE.startsWith("'use client'")).toBe(true)
    expect(PAGE.match(/<h1\b/g) ?? []).toHaveLength(1)
    expect(PAGE).toMatch(/<h1[^>]*>\s*数据管理\s*<\/h1>/)
  })

  it('两个计数都走 live 端点（总览 + 视频），不是写死数', () => {
    expect(PAGE).toContain("hubGet<DashboardOverview>('/api/admin/dashboard/overview')")
    expect(PAGE).toContain("hubGet<VideosSummary>('/api/videos?limit=1')")
    // 基线只能来自 lib 常量：页面代码里出现 346/2265 字面量就是在展示假数
    // （注释不算：页头注释要写明出处，见 CODE_ONLY 的说明）
    expect(CODE_ONLY).not.toContain('346')
    expect(CODE_ONLY).not.toContain('2265')
    expect(PAGE).toContain('BASELINE_SITES')
    expect(PAGE).toContain('BASELINE_VIDEOS')
    expect(PAGE).toContain('seedStatus(')
  })

  it('两路计数互相独立：一路失败不连累另一路', () => {
    expect(PAGE).toContain('Promise.allSettled')
    expect(PAGE).toContain('overviewError')
    expect(PAGE).toContain('videosError')
    // 失败态只说「暂时读不到」，不拿 0 充数
    expect(PAGE).toContain('暂时读不到')
  })

  it('三个管理入口都在位：恢复、站点、视频', () => {
    expect(PAGE).toContain('href="/admin/data/restore"')
    expect(PAGE).toContain('href="/admin/navigation"')
    expect(PAGE).toContain('href="/admin/videos"')
  })

  it('冷备导出走 hubGet（admin 作用域，普通链接带不上 token），书签走公开直链', () => {
    expect(PAGE).toContain("hubGet<ColdBackupDoc>('/api/export/backup.json')")
    expect(PAGE).toContain('href="/api/hub/export/bookmarks.html"')
    expect(PAGE).toContain('.nhbak.json')
  })

  it('低于基线与空库都有人话提示，且区分两种状态', () => {
    expect(PAGE).toContain('低于基线')
    expect(PAGE).toContain('未灌入')
    expect(PAGE).toContain('已灌入')
    // 空库提示必须点出「漏了整包导入」这个最可能的根因
    expect(PAGE).toContain('漏了整包导入')
  })

  it('刷新按钮复用同一份加载逻辑，不另写一套取数', () => {
    expect(PAGE).toMatch(/onClick=\{\(\) => void load\(\)\}/)
    expect(PAGE).toContain('const load = useCallback')
  })
})

describe('基线导入标记解析 parseBaselineMarker', () => {
  const marker = {
    version: 1,
    at: '2026-11-11T02:00:00.000Z',
    navigation: { status: 'imported', count: 298, fileCount: 298, categories: 60 },
    videos: { status: 'skipped_existing', count: 2265, fileCount: 2265 },
  }

  it('标记本体（中枢当前实际返回）解析为 present，字段逐项对齐 baseline.ts 口径', () => {
    const parsed = parseBaselineMarker(marker)
    expect(parsed.kind).toBe('present')
    if (parsed.kind !== 'present') return
    expect(parsed.marker.version).toBe(1)
    expect(parsed.marker.at).toBe(marker.at)
    expect(parsed.marker.navigation.status).toBe('imported')
    expect(parsed.marker.navigation.count).toBe(298)
    expect(parsed.marker.navigation.categories).toBe(60)
    expect(parsed.marker.videos.status).toBe('skipped_existing')
    expect(parsed.marker.videos.fileCount).toBe(2265)
    expect(parsed.marker.videos.categories).toBeNull()
  })

  it('count/fileCount 为 null（关闭/文件不可读）时保留 null，不拿 0 充数', () => {
    const parsed = parseBaselineMarker({
      version: 1,
      at: '2026-11-11T02:00:00.000Z',
      navigation: { status: 'disabled', count: null, fileCount: null, categories: null },
      videos: { status: 'failed', count: 0, fileCount: 12, error: 'boom' },
    })
    expect(parsed.kind).toBe('present')
    if (parsed.kind !== 'present') return
    expect(parsed.marker.navigation.count).toBeNull()
    expect(parsed.marker.videos.error).toBe('boom')
  })

  it('文档不存在的各种回法都判 missing（老部署无记录）', () => {
    expect(parseBaselineMarker(null).kind).toBe('missing')
    expect(parseBaselineMarker(undefined).kind).toBe('missing')
    expect(parseBaselineMarker('null').kind).toBe('missing')
    expect(parseBaselineMarker({ synced: false, document: null }).kind).toBe('missing')
    expect(parseBaselineMarker({ document: null }).kind).toBe('missing')
  })

  it('信封包了一层时拆开解析', () => {
    expect(parseBaselineMarker({ document: marker }).kind).toBe('present')
    expect(parseBaselineMarker({ synced: true, document: marker }).kind).toBe('present')
    expect(parseBaselineMarker(JSON.stringify(marker)).kind).toBe('present')
  })

  it('结构对不上判 invalid，不误报 missing 也不硬凑 present', () => {
    expect(parseBaselineMarker({}).kind).toBe('invalid')
    expect(parseBaselineMarker(42).kind).toBe('invalid')
    expect(parseBaselineMarker('not-json').kind).toBe('invalid')
    expect(
      parseBaselineMarker({
        version: 1,
        at: '2026-11-11T02:00:00.000Z',
        navigation: { status: 'weird', count: 1, fileCount: 1 },
        videos: { status: 'imported', count: 1, fileCount: 1 },
      }).kind,
    ).toBe('invalid')
    expect(
      parseBaselineMarker({
        version: 1,
        navigation: marker.navigation,
        videos: marker.videos,
      }).kind,
    ).toBe('invalid')
  })

  it('五种状态全认：imported/skipped_existing/missing_file/failed/disabled', () => {
    for (const status of ['imported', 'skipped_existing', 'missing_file', 'failed', 'disabled']) {
      const parsed = parseBaselineMarker({
        version: 1,
        at: '2026-11-11T02:00:00.000Z',
        navigation: { status, count: 1, fileCount: 1 },
        videos: { status, count: 1, fileCount: 1 },
      })
      expect(parsed.kind).toBe('present')
    }
  })
})

describe('数据管理页：基线导入标记卡（A9 合并）', () => {
  it('标记走与其它卡同一条取数通道：hubGet 读 /api/storage 的 baseline-import.json', () => {
    expect(PAGE).toContain("hubGet<unknown>('/api/storage?path=baseline-import.json')")
    expect(PAGE).toContain('parseBaselineMarker(')
    expect(PAGE).toContain('baselineError')
    expect(PAGE).toContain('baselineMissing')
  })

  it('卡片在位：标题、五种状态文案与无记录降级文案齐全', () => {
    expect(PAGE).toContain('冷启动基线导入')
    expect(PAGE).toContain('已自动导入')
    expect(PAGE).toContain('已有数据，已跳过（正常）')
    expect(PAGE).toContain('基线文件缺失')
    expect(PAGE).toContain('导入失败')
    expect(PAGE).toContain('基线导入已关闭')
    expect(PAGE).toContain('暂无基线导入记录')
    // 读取失败只坏这一张卡：同款「暂时读不到」口径，不整页报错
    expect(PAGE).toContain('基线导入记录暂时读不到')
  })

  it('标记卡取数并入同一份 load 的 allSettled，三路互不连累', () => {
    expect(PAGE).toContain('baselineResult')
    expect(PAGE).toMatch(/Promise\.allSettled\(\[[\s\S]*baseline-import\.json/)
  })
})

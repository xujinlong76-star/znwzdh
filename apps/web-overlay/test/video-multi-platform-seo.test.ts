import { describe, expect, it, vi } from 'vitest'
import {
  VIDEO_PLATFORM_REGISTRY,
  detectVideoPlatform,
  extractOpenGraphAndJsonLdFromHtml,
  harvestMultiPlatformVideosForKeyword,
  parseIso8601DurationToSeconds,
  resolveMultiPlatformVideoUrl,
} from '../src/lib/video-multi-platform-harvester'
import {
  auditVideoSeoReadiness,
  buildVideoEmbedUrlForSeo,
  cleanVideoChaptersForRender,
  cleanVideoTranscriptForRender,
  enrichVideoItemSeo,
  generateVideoBreadcrumbSchema,
  generateVideoObjectSchema,
  generateVideoRssFeed,
  generateVideoSitemapXml,
  submitUrlsToIndexNow,
} from '../src/lib/video-seo'
import type { NavigationSubItem } from '../src/types/navigation'

describe('多平台视频采集与搜索引擎收录 (SEO) 深度套件', () => {
  describe('1. 国内外视频平台 URL 识别 (detectVideoPlatform)', () => {
    it('支持识别国内主流平台 (Bilibili)', () => {
      expect(detectVideoPlatform('https://www.bilibili.com/video/BV1xx411c7mD')).toMatchObject({
        platform: 'bilibili',
        bvid: 'BV1xx411c7mD',
      })
    })

    it('已下线的 6 个平台 (抖音 / 快手 / 西瓜 / 小红书 / 腾讯 / 优酷) 不再冒充专属平台，走 custom 兜底', () => {
      // 2026-11-13 B 组 #27：这 6 个平台从未进入采集分支，识别器与嵌入支持一并删除；
      // 它们的链接不再被识别为专属平台，而是按任意网页走 custom 兜底。
      for (const url of [
        'https://www.douyin.com/video/7321098765432109876',
        'https://www.kuaishou.com/short-video/3x8a9b2c3d4e5f6',
        'https://www.ixigua.com/7291234567890123456',
        'https://www.xiaohongshu.com/explore/65a1b2c3000000001e02f3a4',
        'https://v.qq.com/x/page/u3245abcdef.html',
        'https://v.youku.com/v_show/id_XNTk4NzY1NDMyMA==.html',
      ]) {
        expect(detectVideoPlatform(url)?.platform).toBe('custom')
      }
    })

    it('支持识别国际与开源联邦平台 (YouTube / Vimeo / TED / Dailymotion / PeerTube / Custom)', () => {
      expect(detectVideoPlatform('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toMatchObject({
        platform: 'youtube',
        externalId: 'dQw4w9WgXcQ',
      })
      expect(detectVideoPlatform('https://vimeo.com/76979871')).toMatchObject({
        platform: 'vimeo',
        externalId: '76979871',
      })
      expect(
        detectVideoPlatform('https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity')
      ).toMatchObject({
        platform: 'ted',
        externalId: 'sir_ken_robinson_do_schools_kill_creativity',
      })
      expect(detectVideoPlatform('https://www.dailymotion.com/video/x8abcde')).toMatchObject({
        platform: 'dailymotion',
        externalId: 'x8abcde',
      })
      expect(detectVideoPlatform('https://framatube.org/w/kkGMgK9ZtnKfYAgnEtQxbv')).toMatchObject({
        platform: 'peertube',
        externalId: 'kkGMgK9ZtnKfYAgnEtQxbv',
        instanceOrigin: 'https://framatube.org',
      })
      expect(detectVideoPlatform('https://developer.apple.com/videos/play/wwdc2024/101/')).toMatchObject({
        platform: 'custom',
      })
    })

    it('仿冒域名不得被认成官方平台（CodeQL missing-regexp-anchor #326 同族）', () => {
      for (const url of [
        'https://badvimeo.com/76979871',
        'https://vimeo.com.evil.com/76979871',
        'https://evil.com/vimeo.com/76979871',
        'https://nott ted.com/talks/abc'.replace(' ', ''),
        'https://ted.com.evil.com/talks/abc',
        'https://notyoutube.com/watch?v=dQw4w9WgXcQ',
        'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ',
        'https://notdailymotion.com/video/x8abcde',
      ]) {
        expect(detectVideoPlatform(url)?.platform).toBe('custom')
      }
      // 裸域名与 www 子域仍可识别
      expect(detectVideoPlatform('vimeo.com/76979871')?.platform).toBe('vimeo')
      expect(detectVideoPlatform('https://www.vimeo.com/76979871')?.platform).toBe('vimeo')
      // YouTube 官方子域与协议相对链接不得被锚定误伤（每小时维护 23:28 复核）
      expect(detectVideoPlatform('https://music.youtube.com/watch?v=dQw4w9WgXcQ')?.platform).toBe('youtube')
      expect(detectVideoPlatform('//www.youtube.com/watch?v=dQw4w9WgXcQ')?.platform).toBe('youtube')
    })

    it('Vimeo 主机锚定：仿冒主机不误判', () => {
      for (const url of [
        'https://notvimeo.com/76979871',
        'https://evil.example.com/vimeo.com/76979871',
        'https://vimeo.com.evil.example.com/76979871',
      ]) {
        expect(detectVideoPlatform(url)?.platform).not.toBe('vimeo')
      }
      expect(detectVideoPlatform('https://player.vimeo.com/video/76979871')).toMatchObject({
        platform: 'vimeo',
        externalId: '76979871',
      })
      expect(detectVideoPlatform('https://www.vimeo.com/76979871')).toMatchObject({
        platform: 'vimeo',
        externalId: '76979871',
      })
    })

    it('注册表包含完整的 7 个平台能力声明', () => {
      // 2026-11-13 B 组 #27：抖音 / 快手 / 西瓜 / 小红书 / 腾讯 / 优酷 6 个平台下线，13 → 7
      expect(Object.keys(VIDEO_PLATFORM_REGISTRY)).toHaveLength(7)
    })
  })

  describe('2. 网页结构化元数据嗅探器 (OpenGraph + JSON-LD VideoObject)', () => {
    it('能够解析 ISO 8601 时长与 JSON-LD VideoObject / OpenGraph 元数据', () => {
      expect(parseIso8601DurationToSeconds('PT1H15M30S')).toBe(4530)
      expect(parseIso8601DurationToSeconds('PT25M40S')).toBe(1540)

      const sampleHtml = `
        <!DOCTYPE html>
        <html>
          <head>
            <meta property="og:title" content="DeepSeek R1 大模型微调与部署全攻略" />
            <meta property="og:description" content="从零掌握 DeepSeek 本地推理、vLLM 量化与高并发网关部署实战。" />
            <meta property="og:image" content="//cdn.example.com/cover.jpg" />
            <meta name="keywords" content="DeepSeek, LLM, vLLM, 模型部署" />
            <script type="application/ld+json">
              {
                "@context": "https://schema.org",
                "@type": "VideoObject",
                "name": "DeepSeek R1 大模型微调与部署全攻略",
                "duration": "PT32M15S",
                "uploadDate": "2026-02-15T08:00:00Z",
                "author": { "@type": "Person", "name": "AI架构师老王" },
                "interactionStatistic": [
                  {
                    "@type": "InteractionCounter",
                    "interactionType": "https://schema.org/WatchAction",
                    "userInteractionCount": 128000
                  }
                ]
              }
            </script>
          </head>
        </html>
      `
      const extracted = extractOpenGraphAndJsonLdFromHtml(sampleHtml)
      expect(extracted.title).toBe('DeepSeek R1 大模型微调与部署全攻略')
      expect(extracted.description).toContain('vLLM 量化')
      expect(extracted.durationSec).toBe(1935)
      expect(extracted.author).toBe('AI架构师老王')
      expect(extracted.views).toBe(128000)
      expect(extracted.keywords).toEqual(['DeepSeek', 'LLM', 'vLLM', '模型部署'])
    })

    it('解实体只做单遍：双重转义 `&amp;lt;` 不得再解成 `<`（R7 判别项）', () => {
      const sampleHtml = `
        <!DOCTYPE html>
        <html>
          <head>
            <script type="application/ld+json">
              {
                "@context": "https://schema.org",
                "@type": "VideoObject",
                "name": "A &amp;lt;tag&amp;gt; B",
                "description": "Fish &amp; Chips — It&#x27;s &#X27;quoted&#x27; — A &amp;nbsp; B"
              }
            </script>
          </head>
        </html>
      `
      const extracted = extractOpenGraphAndJsonLdFromHtml(sampleHtml)
      // 判别项：旧链式 replace 会把 `&amp;lt;` 两次解成 `<`、把 `&amp;nbsp;`
      // 先解成 `&nbsp;` 再解成空格，单遍只解一层
      expect(extracted.title).toBe('A &lt;tag&gt; B')
      expect(extracted.description).toBe(`Fish & Chips — It's 'quoted' — A &nbsp; B`)
    })
  })

  describe('3. 多平台单链解析与主题词批量采集', () => {
    it('resolveMultiPlatformVideoUrl 支持解析 Dailymotion 并自动生成 SEO 字段', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          id: 'x8abcde',
          title: 'Kubernetes 生产集群高可用架构实战',
          description: '深入讲解 K8s 控制平面高可用、etcd 备份恢复与 Cilium eBPF 网络优化。',
          duration: 1860,
          thumbnail_720_url: 'https://s1.dmcdn.net/v/x8abcde/x720',
          'owner.screenname': 'CloudNativeLab',
          views_total: 42000,
          created_time: 1740000000,
        }),
      })

      const resolved = await resolveMultiPlatformVideoUrl(
        'https://www.dailymotion.com/video/x8abcde',
        mockFetch as unknown as typeof fetch
      )
      expect(resolved.videoConfig.type).toBe('dailymotion')
      expect(resolved.videoConfig.videoId).toBe('x8abcde')
      expect(resolved.videoConfig.seoSlug).toContain('dailymotion-x8abcde')
      expect(resolved.videoConfig.seoTitle).toContain('Kubernetes 生产集群高可用架构实战')
      expect(resolved.videoConfig.seoKeywords?.length).toBeGreaterThan(0)
      expect(resolved.videoConfig.indexable).toBe(true)
    })

    it('直连失败的兜底不编造分数：qualityScore / freshnessScore 均为 0', async () => {
      // 旧兜底硬编码 78/78：一次都没抓到数据的视频直接越过入库门禁。
      const mockFetch = vi.fn().mockRejectedValue(new Error('network down'))
      const resolved = await resolveMultiPlatformVideoUrl(
        'https://www.dailymotion.com/video/x8abcde',
        mockFetch as unknown as typeof fetch
      )
      expect(resolved.videoConfig.qualityScore).toBe(0)
      expect(resolved.videoConfig.freshnessScore).toBe(0)
    })

    it('harvestMultiPlatformVideosForKeyword 支持从 Dailymotion 采集并注入 SEO 元数据', async () => {
      const mockFetch = vi.fn().mockImplementation(async (url: string) => {
        if (url.includes('api.dailymotion.com')) {
          return {
            ok: true,
            json: async () => ({
              list: [
                {
                  id: 'x9k8j7',
                  title: 'Rust 异步运行时 Tokio 源码深度剖析',
                  description: '详解 Tokio 调度器、协作式任务抢占与零拷贝 IO。',
                  duration: 2100,
                  thumbnail_720_url: 'https://s1.dmcdn.net/v/x9k8j7/x720',
                  'owner.screenname': 'RustaceanCN',
                  views_total: 85000,
                  created_time: 1741000000,
                },
              ],
            }),
          }
        }
        return { ok: false, json: async () => ({}) }
      })

      const items = await harvestMultiPlatformVideosForKeyword(
        'Rust eBPF',
        {
          platforms: ['dailymotion'],
          minDurationSec: 180,
          limitPerKeyword: 2,
        },
        mockFetch as unknown as typeof fetch
      )

      expect(items).toHaveLength(1)
      expect(items[0].videoConfig?.type).toBe('dailymotion')
      expect(items[0].videoConfig?.seoSlug).toContain('dailymotion-x9k8j7')
    })
  })

  describe('4. 搜索引擎结构化数据 (Schema.org VideoObject + Key Moments + Sitemap)', () => {
    const sampleItem: NavigationSubItem = enrichVideoItemSeo(
      {
        id: 'vid_seo_01',
        title: 'Next.js 16 SSR 与 ISR 搜索引擎优化实战',
        href: 'https://www.bilibili.com/video/BV1seo411c7m',
        description: '全面解析 Next.js 16 Metadata API、JSON-LD VideoObject、动态 Sitemap 与 Core Web Vitals 优化。',
        icon: 'https://i0.hdslb.com/bfs/archive/sample.jpg',
        enabled: true,
        videoConfig: {
          type: 'bilibili',
          bvid: 'BV1seo411c7m',
          author: '前端架构师',
          durationSec: 1540,
          publishedAt: '2026-03-01T12:00:00.000Z',
          qualityScore: 92,
          healthStatus: 'healthy',
          stats: { views: 68000, likes: 5400, favorites: 3200 },
          chapters: [
            { startTime: 0, title: '为什么视频内容需要独立索引落地页' },
            { startTime: 420, title: 'VideoObject 与 Google Key Moments 配置' },
            { startTime: 980, title: 'Google Video Sitemap 与 IndexNow 自动推送' },
          ],
        },
      },
      '全栈架构'
    )

    it('generateVideoObjectSchema 生成包含 Clip (Key Moments) 与 SeekToAction 的完整 Schema', () => {
      const schema = generateVideoObjectSchema(sampleItem, 'https://nav.example.com') as Record<string, any>
      expect(schema['@type']).toBe('VideoObject')
      expect(schema.duration).toBe('PT25M40S')
      expect(schema.url).toBe('https://nav.example.com/videos/v/vid_seo_01')
      expect(schema.embedUrl).toContain('player.bilibili.com')
      expect(schema.hasPart).toHaveLength(3)
      expect(schema.hasPart[0]['@type']).toBe('Clip')
      expect(schema.hasPart[0].startOffset).toBe(0)
      expect(schema.hasPart[0].endOffset).toBe(420)
      expect(schema.potentialAction['@type']).toBe('SeekToAction')
      expect(schema.interactionStatistic.length).toBeGreaterThanOrEqual(2)

      const breadcrumb = generateVideoBreadcrumbSchema(
        sampleItem,
        '全栈架构',
        'cat_fullstack',
        'https://nav.example.com'
      ) as Record<string, any>
      expect(breadcrumb['@type']).toBe('BreadcrumbList')
      expect(breadcrumb.itemListElement).toHaveLength(4)
    })

    it('generateVideoSitemapXml 过滤失效视频并输出 player_loc、view_count 与 tag', () => {
      const brokenItem: NavigationSubItem = {
        id: 'vid_broken_02',
        title: '已失效视频',
        href: 'https://www.bilibili.com/video/BV1broken',
        enabled: true,
        videoConfig: {
          type: 'bilibili',
          bvid: 'BV1broken',
          healthStatus: 'broken',
        },
      }
      const xml = generateVideoSitemapXml([sampleItem, brokenItem], 'https://nav.example.com')
      expect(xml).toContain('<loc>https://nav.example.com/videos/v/vid_seo_01</loc>')
      expect(xml).toContain('<video:player_loc')
      expect(xml).toContain('<video:view_count>68000</video:view_count>')
      expect(xml).not.toContain('vid_broken_02')
    })

    it('buildVideoEmbedUrlForSeo 与 auditVideoSeoReadiness 准确评估多平台视频', () => {
      // 已下线平台不再有专属嵌入地址：裸配置无 href 可回退，返回空串而非编造播放器地址
      expect(buildVideoEmbedUrlForSeo({ type: 'douyin', videoId: '7321098765432109876' } as never)).toBe('')
      expect(buildVideoEmbedUrlForSeo({ type: 'tencent', videoId: 'u3245abcdef' } as never)).toBe('')
      expect(buildVideoEmbedUrlForSeo({ type: 'vimeo', videoId: '76979871' })).toContain(
        'player.vimeo.com/video/76979871'
      )

      const audit = auditVideoSeoReadiness([sampleItem])
      expect(audit.totalVideos).toBe(1)
      expect(audit.indexableVideos).toBe(1)
      expect(audit.withKeyMomentsChapters).toBe(1)
      expect(audit.seoScore).toBeGreaterThanOrEqual(90)
    })

    it('audit 章节计数与渲染同口径：脏章节不虚高，正常章计数，synthetic 不计数', () => {
      const make = (chapters: unknown, synthetic?: boolean): NavigationSubItem =>
        ({
          id: 'vid_audit_chapters',
          title: '审计章节',
          href: 'https://www.bilibili.com/video/BV1audit',
          enabled: true,
          videoConfig: { type: 'bilibili', bvid: 'BV1audit', chapters, synthetic },
        }) as never
      for (const dirty of [[null], ['x'], [{}], [{ title: '' }], 'not-array']) {
        expect(auditVideoSeoReadiness([make(dirty)]).withKeyMomentsChapters).toBe(0)
      }
      expect(
        auditVideoSeoReadiness([make([null, { startTime: 0, title: '开场' }])])
          .withKeyMomentsChapters
      ).toBe(1)
      expect(
        auditVideoSeoReadiness([make([{ startTime: 0, title: '开场' }], true)])
          .withKeyMomentsChapters
      ).toBe(0)
    })

    it('generateVideoRssFeed 正确输出符合 RSS 2.0 与 MRSS 媒体扩展格式的聚合源', () => {
      const feedXml = generateVideoRssFeed([sampleItem], 'https://nav.example.com')
      expect(feedXml).toContain('<?xml version="1.0" encoding="UTF-8"?>')
      expect(feedXml).toContain('<rss version="2.0"')
      expect(feedXml).toContain('xmlns:media="http://search.yahoo.com/mrss/"')
      expect(feedXml).toContain('<channel>')
      expect(feedXml).toContain('视频教程订阅源')
      expect(feedXml).toContain('<media:thumbnail')
      expect(feedXml).toContain('<link>https://nav.example.com/videos/v/vid_seo_01</link>')
    })
    it('脏 durationSec 不进 SEO 描述：Infinity/负数/超大值省略时长句，正常值照常', () => {
      const make = (durationSec: number) =>
        enrichVideoItemSeo({
          id: 'vid_dirty_duration',
          title: '脏时长守卫',
          href: 'https://www.bilibili.com/video/BV1dirty',
          description: '短',
          enabled: true,
          videoConfig: { type: 'bilibili', bvid: 'BV1dirty', durationSec },
        }).videoConfig?.seoDescription ?? ''
      for (const dirty of [Infinity, -600, 0, NaN, 1e15, 28801]) {
        expect(make(dirty)).not.toContain('分钟')
        expect(make(dirty)).not.toContain('Infinity')
      }
      expect(make(1540)).toContain('全片时长约 26 分钟')
      expect(make(28800)).toContain('全片时长约 480 分钟')
    })

    it('脏 stats 不进 JSON-LD 与 sitemap：Infinity/超大值省略，小数取整，正常值照常', () => {
      const dirtyItem: NavigationSubItem = {
        ...sampleItem,
        videoConfig: { ...sampleItem.videoConfig!, stats: { views: Infinity, likes: 1e21 } },
      }
      const dirtySchema = generateVideoObjectSchema(dirtyItem, 'https://nav.example.com') as Record<string, any>
      expect(JSON.stringify(dirtySchema)).not.toContain('Infinity')
      expect(dirtySchema.interactionStatistic ?? []).toHaveLength(0)
      const dirtyXml = generateVideoSitemapXml([dirtyItem], 'https://nav.example.com')
      expect(dirtyXml).not.toContain('view_count')
      expect(dirtyXml).not.toContain('Infinity')
      expect(dirtyXml).not.toContain('e+21')

      const fractionalItem: NavigationSubItem = {
        ...sampleItem,
        videoConfig: { ...sampleItem.videoConfig!, stats: { views: 12.9, likes: 3.2 } },
      }
      const fractionalSchema = generateVideoObjectSchema(fractionalItem, 'https://nav.example.com') as Record<string, any>
      expect(fractionalSchema.interactionStatistic.map((x: any) => x.userInteractionCount)).toEqual([12, 3])
      expect(generateVideoSitemapXml([fractionalItem], 'https://nav.example.com')).toContain(
        '<video:view_count>12</video:view_count>'
      )
    })

    it('脏 href/authorUrl 不进 VideoObject JSON-LD：空/javascript/相对/userinfo 省略字段，正常 https 保留', () => {
      for (const href of ['', 'javascript:alert(1)', '/relative/path', 'https://user:pass@evil.example/x']) {
        const dirty: NavigationSubItem = {
          id: 'vid_dirty_href',
          title: '脏链接守卫',
          href,
          enabled: true,
          videoConfig: { type: 'custom', author: '作者', authorUrl: 'javascript:alert(1)' },
        }
        const schema = generateVideoObjectSchema(dirty, 'https://nav.example.com') as Record<string, any>
        expect(schema).not.toHaveProperty('contentUrl')
        expect(schema).not.toHaveProperty('embedUrl')
        expect(schema.author).not.toHaveProperty('url')
      }
      const clean: NavigationSubItem = {
        id: 'vid_clean_href',
        title: '正常链接',
        href: 'https://example.com/watch/1',
        enabled: true,
        videoConfig: { type: 'custom', author: '作者', authorUrl: 'https://example.com/author' },
      }
      const cleanSchema = generateVideoObjectSchema(clean, 'https://nav.example.com') as Record<string, any>
      expect(cleanSchema.contentUrl).toBe('https://example.com/watch/1')
      expect(cleanSchema.embedUrl).toBe('https://example.com/watch/1')
      expect(cleanSchema.author.url).toBe('https://example.com/author')
    })
    it('脏 chapters 不炸页不进 JSON-LD：null 元素/字符串时间/NaN/脏 endTime 跳过，负数钳制，正常章保留', () => {
      const makeSchema = (chapters: unknown, durationSec: unknown = 1540) =>
        generateVideoObjectSchema(
          {
            ...sampleItem,
            videoConfig: {
              ...sampleItem.videoConfig!,
              durationSec: durationSec as number,
              chapters: chapters as never,
            },
          },
          'https://nav.example.com'
        ) as Record<string, any>

      // null/undefined 元素与下一章为 null：不抛错，无 Clip 或仅保留可定界的正常章
      expect(() => makeSchema([null])).not.toThrow()
      expect(makeSchema([null]).hasPart).toBeUndefined()
      expect(makeSchema([undefined]).hasPart).toBeUndefined()
      expect(
        makeSchema([{ startTime: 0, title: '正常章' }, null]).hasPart
      ).toBeUndefined()
      // 非数组 chapters 不产无名 Clip
      expect(makeSchema('abc').hasPart).toBeUndefined()
      // 字符串/NaN 起始秒、脏 endTime、空标题：跳过，不产字符串偏移或 name:null
      expect(makeSchema([{ startTime: '420', title: '字符串时间', endTime: 600 }]).hasPart).toBeUndefined()
      expect(makeSchema([{ startTime: NaN, title: 'NaN 时间', endTime: 600 }]).hasPart).toBeUndefined()
      expect(makeSchema([{ startTime: 0, title: '脏终点', endTime: 'abc' }]).hasPart).toBeUndefined()
      expect(makeSchema([{ startTime: 0, title: '无穷终点', endTime: Infinity }]).hasPart).toBeUndefined()
      expect(makeSchema([{ startTime: 0, title: null, endTime: 100 }]).hasPart).toBeUndefined()
      expect(makeSchema([{ startTime: 0, title: '  ', endTime: 100 }]).hasPart).toBeUndefined()
      // 末章终点取脏 durationSec 时不产 Clip
      expect(makeSchema([{ startTime: 0, title: '末章' }], Infinity).hasPart).toBeUndefined()
      // 负数起始钳到 0、正常章照常产出，偏移均为有限非负整数
      const mixed = makeSchema([
        { startTime: -50, title: '负数章', endTime: 100 },
        null,
        { startTime: 420.9, title: '正常章', endTime: 980 },
      ])
      expect(mixed.hasPart).toHaveLength(2)
      expect(mixed.hasPart[0]).toMatchObject({ name: '负数章', startOffset: 0, endOffset: 100 })
      expect(mixed.hasPart[1]).toMatchObject({ name: '正常章', startOffset: 420, endOffset: 980 })
      expect(JSON.stringify(mixed)).not.toContain('NaN')
    })
  })

  describe('IndexNow 分批提交（submitUrlsToIndexNow）', () => {
    it('超过 500 条时分批循环提交全部 URL，不丢弃尾部', async () => {
      const urls = Array.from({ length: 1200 }, (_, i) => `https://nav.example.com/videos/v/v${i}`)
      const batchSizes: number[] = []
      const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { urlList: string[] }
        batchSizes.push(body.urlList.length)
        return new Response(null, { status: 202 })
      })
      const result = await submitUrlsToIndexNow(urls, {
        key: 'test-key-12345678',
        siteOrigin: 'https://nav.example.com',
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
      expect(batchSizes).toEqual([500, 500, 200])
      expect(result).toMatchObject({ submitted: 1200, ok: true, truncated: false, totalUrls: 1200 })
    })

    it('某批失败时如实上报已提交数与失败批次，其余批次继续', async () => {
      const urls = Array.from({ length: 700 }, (_, i) => `https://nav.example.com/videos/v/v${i}`)
      let call = 0
      const fetchImpl = vi.fn(async () => {
        call += 1
        return new Response(null, { status: call === 1 ? 500 : 202 })
      })
      const result = await submitUrlsToIndexNow(urls, {
        key: 'test-key-12345678',
        siteOrigin: 'https://nav.example.com',
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
      expect(result.submitted).toBe(200)
      expect(result.ok).toBe(false)
      expect(result.error).toContain('第 1 批')
    })

    it('默认 keyLocation 指向运行时路由 /indexnow-key.txt，不用构建期 /{key}.txt', async () => {
      const bodies: Array<{ host: string; key: string; keyLocation: string }> = []
      const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)))
        return new Response(null, { status: 202 })
      })
      const result = await submitUrlsToIndexNow(['https://nav.example.com/videos/v/v0'], {
        key: 'test-key-12345678',
        siteOrigin: 'https://nav.example.com',
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
      expect(result.ok).toBe(true)
      expect(bodies).toHaveLength(1)
      expect(bodies[0].keyLocation).toBe('https://nav.example.com/indexnow-key.txt')
    })

    it('显式 keyLocation 优先于默认运行时路由', async () => {
      const bodies: Array<{ keyLocation: string }> = []
      const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)))
        return new Response(null, { status: 202 })
      })
      await submitUrlsToIndexNow(['https://nav.example.com/videos/v/v0'], {
        key: 'test-key-12345678',
        siteOrigin: 'https://nav.example.com',
        keyLocation: 'https://nav.example.com/custom-key.txt',
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
      expect(bodies[0].keyLocation).toBe('https://nav.example.com/custom-key.txt')
    })
  })

  describe('详情页渲染面脏章节/字幕清洗', () => {
    it('章节：null/非对象/空标题/脏起始秒逐条跳过，合法保留且负数钳 0', () => {
      expect(
        cleanVideoChaptersForRender([
          null,
          'x',
          { title: '', timeSec: 1 },
          { title: '脏时间', timeSec: '12' },
          { title: 'NaN', startTime: Number.NaN },
          { title: '开场', timeSec: -5 },
          { title: '正文', startTime: 61.9 },
          { title: '无时间保留旧口径' },
        ]),
      ).toEqual([
        { title: '开场', startSec: 0 },
        { title: '正文', startSec: 61 },
        { title: '无时间保留旧口径', startSec: 0 },
      ])
      expect(cleanVideoChaptersForRender('not-array')).toEqual([])
      expect(cleanVideoChaptersForRender(undefined)).toEqual([])
    })

    it('字幕：null/空文本/脏起始秒跳过，不编造假时间戳', () => {
      expect(
        cleanVideoTranscriptForRender([
          null,
          { startSec: 0, text: '  ' },
          { startSec: '3', text: '脏时间' },
          { text: '缺时间' },
          { startSec: 3.7, text: '第一句' },
        ]),
      ).toEqual([{ startSec: 3, text: '第一句' }])
      expect(cleanVideoTranscriptForRender(null)).toEqual([])
    })
  })
})

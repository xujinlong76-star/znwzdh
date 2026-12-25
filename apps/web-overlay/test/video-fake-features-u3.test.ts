import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAlignedBilingualCues } from '@/lib/video-bilingual-transcriber'
import { buildSlidesFromChapters } from '@/lib/video-slide-detector'
import { extractHeuristicChapters } from '@/lib/video-ai-summary'
import { evaluateVideoWithAIModel } from '@/lib/video-autonomous-ai-harvester'
import { MultiSourceConnector } from '@/lib/video-multi-source-connector'
import { signHmacSha256 } from '@/lib/webhook-signature'
import type { VideoChapter } from '@/types/navigation'

/**
 * U-3 假功能清零回归测试（2026-12-04 深研 G1/G2）。
 *
 * G1：无章节视频曾打开即见 3 页编造课件（假标题/假时间戳/假 OCR 关键词），
 *     还可导出讲义。修复后：无章节 → 空课件列表（UI 显示诚实空态）；
 *     章节无 summary 时不编造关键词。
 * G2：无译文时曾把原文加上「译: 」前缀冒充译文行。修复后：无译文 →
 *     targetText 为空字符串，UI 不渲染译文行。
 */
describe('U-3 G2 卡拉OK假译文清零', () => {
  it('无译文的 cue 不编造译文行（targetText 为空）', () => {
    const cues = buildAlignedBilingualCues([
      { id: 'c1', startSec: 0, endSec: 5, text: 'Hello world' },
      { id: 'c2', startSec: 5, endSec: 9, text: 'Second line', translation: '   ' },
    ])
    expect(cues).toHaveLength(2)
    expect(cues[0]!.targetText).toBe('')
    expect(cues[1]!.targetText).toBe('')
    // 原文行不受影响：卡拉OK 高亮仍基于真实原文 token
    expect(cues[0]!.sourceText).toBe('Hello world')
    expect(cues[0]!.tokens.length).toBeGreaterThan(0)
  })

  it('有真实译文时原样保留', () => {
    const cues = buildAlignedBilingualCues([
      { id: 'c1', startSec: 0, endSec: 5, text: 'Hello world', translation: '你好世界' },
    ])
    expect(cues[0]!.targetText).toBe('你好世界')
  })
})

describe('U-3 G1 视频课件编造清零', () => {
  it('无章节时课件列表为空（不生成默认课件）', () => {
    expect(buildSlidesFromChapters([])).toEqual([])
  })

  it('有章节时按章节生成，关键词只来自真实 summary', () => {
    const chapters: VideoChapter[] = [
      { id: 'ch1', title: '开场', startTime: 0, duration: 120, summary: '背景 介绍 目标' },
      { id: 'ch2', title: '实操', startTime: 120, duration: 300 },
    ]
    const slides = buildSlidesFromChapters(chapters)
    expect(slides).toHaveLength(2)
    expect(slides[0]!.title).toBe('开场')
    expect(slides[0]!.timestampSec).toBe(0)
    expect(slides[0]!.ocrKeywords).toEqual(['背景', '介绍', '目标'])
    // 无 summary 的章节：不编造关键词
    expect(slides[1]!.ocrKeywords).toEqual([])
  })

  it('估算章节显式标记 estimatedChapters，且免责声明不被当关键词', () => {
    const est = extractHeuristicChapters('某教程', '没有时间戳的简介', 1200)
    expect(est.estimatedChapters).toBe(true)
    expect(est.chapters.length).toBeGreaterThan(0)
    const slides = buildSlidesFromChapters(est.chapters)
    for (const s of slides) {
      expect(s.ocrKeywords).toEqual([])
    }
    const real = extractHeuristicChapters('某教程', '00:00 开场\n05:00 实操', 1200)
    expect(real.estimatedChapters).toBe(false)
  })
})

describe('U-3 采集诚实化（排查同族）', () => {
  it('规则评分拒绝理由不冒充 AI 审核', () => {
    const short = evaluateVideoWithAIModel({ title: 'React 入门', durationSec: 60 })
    expect(short.isApproved).toBe(false)
    const noKeyword = evaluateVideoWithAIModel({ title: '今天天气不错', durationSec: 1200 })
    expect(noKeyword.isApproved).toBe(false)
    expect(noKeyword.rejectReason ?? '').not.toContain('AI')
    const lowScore = evaluateVideoWithAIModel({ title: '震惊！React 绝了', durationSec: 600 })
    expect(lowScore.rejectReason ?? '').not.toContain('AI 综合评分')
  })

  it('入库不写死 healthStatus healthy（未探活只能 unverified）', () => {
    // S1b 扩清单（2026-12-25）：原断言只守 harvester，webhook 连接器两处
    // （processWebhook / processAdminTestPayload）同型漏网未被守住，现一并纳入。
    // 不做全仓禁 healthy：harvester/multi-platform 等真 healthy 写入有平台
    // 响应 + lastVerifiedAt 证据，误扩会误伤真写入；只钉未探活入库这两文件。
    const here = dirname(fileURLToPath(import.meta.url))
    const cases: Array<[string, number]> = [
      ['video-autonomous-ai-harvester.ts', 1],
      ['video-multi-source-connector.ts', 2],
    ]
    for (const [file, unverifiedCount] of cases) {
      const src = readFileSync(join(here, '..', 'src', 'lib', file), 'utf8')
      expect(src, file).not.toContain("healthStatus: 'healthy'")
      expect(src, file).toContain("healthStatus: 'unverified'")
      expect(src.match(/healthStatus: 'unverified'/g)?.length ?? 0, file).toBe(unverifiedCount)
    }
  })

  it('webhook 双通道入库 healthStatus 为 unverified 且无 lastVerifiedAt（S1b）', () => {
    // payload 照 video-harvest-guard.test.ts 已证放行形态（bilibili + 真实 stats）。
    const secret = 'u3-webhook-health-secret'
    const connector = new MultiSourceConnector(secret)
    const payload = {
      event: 'video_published' as const,
      timestamp: Date.now(),
      source: 'bilibili' as const,
      data: {
        id: 'BV1U3HealthProbe',
        title: 'DeepSeek-R1 分布式集群部署微调与 Agent 企业级实战',
        description: '系统深入讲解 LLM、Agent 原理、RAG 向量检索以及分布式架构调优。',
        author: '架构先锋',
        durationSec: 2400,
        url: 'https://www.bilibili.com/video/BV1U3HealthProbe',
        domain: 'cat_ai_engineering',
        stats: { views: 8000, likes: 300, danmaku: 80 },
      },
    }

    const admin = connector.processAdminTestPayload(payload)
    expect(admin.ok).toBe(true)
    expect(admin.subItem?.videoConfig?.healthStatus).toBe('unverified')
    expect(admin.subItem?.videoConfig?.lastVerifiedAt).toBeUndefined()

    const raw = JSON.stringify(payload)
    const webhook = connector.processWebhook(payload, signHmacSha256(raw, secret), raw)
    expect(webhook.ok).toBe(true)
    expect(webhook.subItem?.videoConfig?.healthStatus).toBe('unverified')
    expect(webhook.subItem?.videoConfig?.lastVerifiedAt).toBeUndefined()
  })
})

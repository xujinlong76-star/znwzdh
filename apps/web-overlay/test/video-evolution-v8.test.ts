import { describe, it, expect } from 'vitest'
import {
  computeDifferenceHash,
  hammingDistance,
  detectSlideTransitions,
} from '@/lib/video-slide-detector'
import type { OpaqueSession } from '@/lib/video-opaque-sandbox'
import {
  CURATED_TRENDING_TOPICS,
} from '@/lib/video-trending-harvester'

describe('Proposal [1]: Presentation Slide Deck & Chapter Boundary Detector', () => {
  it('computes 64-bit difference hash and evaluates hamming distance', () => {
    // 8 rows x 9 cols
    const matrixA = Array.from({ length: 8 }, () => [10, 20, 30, 40, 50, 60, 70, 80, 90])
    const matrixB = Array.from({ length: 8 }, () => [90, 80, 70, 60, 50, 40, 30, 20, 10])

    const hashA = computeDifferenceHash(matrixA, 9, 8)
    const hashB = computeDifferenceHash(matrixB, 9, 8)

    expect(typeof hashA).toBe('bigint')
    expect(typeof hashB).toBe('bigint')

    const dist = hammingDistance(hashA, hashB)
    expect(dist).toBeGreaterThan(30) // Strong visual contrast
  })

  it('detects slide page transitions across frame samples', () => {
    const mat1 = Array.from({ length: 8 }, () => [10, 20, 30, 40, 50, 60, 70, 80, 90])
    const mat2 = Array.from({ length: 8 }, () => [90, 80, 70, 60, 50, 40, 30, 20, 10])

    const samples = [
      { timeSec: 0, grayscaleMatrix: mat1, title: '课程体系概览' },
      { timeSec: 3, grayscaleMatrix: mat1 },
      { timeSec: 10, grayscaleMatrix: mat2, title: '核心原理深度剖析' },
      { timeSec: 15, grayscaleMatrix: mat2 },
    ]

    const slides = detectSlideTransitions(samples, {
      hammingDistanceThreshold: 10,
      minSlideDurationSec: 4,
    })

    expect(slides.length).toBe(2)
    expect(slides[0]!.pageNumber).toBe(1)
    expect(slides[0]!.title).toContain('课程体系概览')
    expect(slides[1]!.pageNumber).toBe(2)
    expect(slides[1]!.title).toContain('核心原理')
  })
})



describe('Trending Video Automated Harvester & Content Enrichment', () => {
  it('contains high-caliber curated trending topics', () => {
    expect(CURATED_TRENDING_TOPICS.length).toBeGreaterThanOrEqual(4)

    // 原断言硬绑「必须有一条 keyword 含 DeepSeek」——候选池换选题就红，
    // 但它想守的其实是「候选质量」。改成对**每一条**都成立的结构性契约：
    //   - 必须有章节大纲（否则 UI 的章节树是空的）
    //   - bvid 必须符合 B 站真实格式（BV + 10 位）
    //   - 时长必须为正
    //   - 至少要覆盖 4 个不同领域，否则「热点」退化成单一垂类
    for (const topic of CURATED_TRENDING_TOPICS) {
      expect(topic.chapters.length, `${topic.keyword} 缺章节大纲`).toBeGreaterThanOrEqual(2)
      expect(topic.bvidFallback, `${topic.keyword} 的 BV 号格式不合法`).toMatch(/^BV[0-9A-Za-z]{10}$/)
      expect(topic.durationSec, `${topic.keyword} 时长异常`).toBeGreaterThan(0)
    }

    const domains = new Set(CURATED_TRENDING_TOPICS.map(t => t.domain))
    expect(domains.size).toBeGreaterThanOrEqual(4)
  })

})

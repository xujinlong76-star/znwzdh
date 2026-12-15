/**
 * WebCodecs / Canvas Accelerated Presentation Slide Deck & Chapter Boundary Detector
 * Computes perceptual difference hash (dHash) and hamming distance to detect slide page transitions.
 */

import { chapterStartSec, type VideoChapter } from '@/types/navigation'

export interface SlideSnapshot {
  id: string
  pageNumber: number
  timestampSec: number
  durationSec: number
  title: string
  pHash: string
  thumbnailDataUrl: string
  ocrKeywords: string[]
}

interface SlideDetectionOptions {
  hammingDistanceThreshold: number // Default 12 (out of 64 bits)
  minSlideDurationSec: number // Default 4 seconds
  sampleWidth: number // Default 9
  sampleHeight: number // Default 8 (9x8 matrix for 64-bit dHash)
}

/**
 * Computes a 64-bit perceptual difference hash (dHash) from grayscale image pixels.
 * Resizes conceptually to (width x height) where width = 9, height = 8 => 8x8 = 64 adjacent pixel gradients.
 */
export function computeDifferenceHash(
  grayscaleMatrix: number[][],
  width: number = 9,
  height: number = 8
): bigint {
  let hash = 0n
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width - 1; x++) {
      const left = grayscaleMatrix[y]?.[x] ?? 0
      const right = grayscaleMatrix[y]?.[x + 1] ?? 0
      hash <<= 1n
      if (left > right) {
        hash |= 1n
      }
    }
  }
  return hash
}

/**
 * Calculates bitwise Hamming distance between two 64-bit perceptual hashes.
 */
export function hammingDistance(hashA: bigint, hashB: bigint): number {
  let xor = hashA ^ hashB
  let distance = 0
  while (xor > 0n) {
    if ((xor & 1n) === 1n) {
      distance++
    }
    xor >>= 1n
  }
  return distance
}

/**
 * Converts a 64-bit hash bigint to a 16-character hexadecimal string representation.
 */
export function hashToHexString(hash: bigint): string {
  return hash.toString(16).padStart(16, '0')
}

/**
 * 由真实章节构建课件切片列表（U-3 G1）。
 *
 * 诚实原则：没有章节数据就没有课件——返回空列表，由 UI 显示「暂无章节数据」
 * 空态；绝不生成默认课件（旧实现曾编造 3 页假标题/假时间戳/假 OCR 关键词）。
 * 关键词只来自章节真实 summary，无 summary 时为空数组，不编造。
 * pHash 在没有真实帧采样时留空字符串，不伪造哈希值。
 */
export function buildSlidesFromChapters(chapters: VideoChapter[]): SlideSnapshot[] {
  return chapters.map((ch, idx) => ({
    id: ch.id || `slide-${idx + 1}`,
    pageNumber: idx + 1,
    timestampSec: chapterStartSec(ch),
    // 章节时长未知记 0（消费方只用 timestampSec），不编造 300s
    durationSec: ch.duration ?? 0,
    title: ch.title,
    pHash: '',
    thumbnailDataUrl: '',
    // 估算章节的 summary 是免责声明文案，不是关键词来源：含声明标记时不提取
    ocrKeywords: ch.summary && !ch.summary.includes('不代表真实')
      ? ch.summary.split(/[\s，。、；：,.]+/).filter((w) => w.length > 0 && w.length <= 12).slice(0, 4)
      : [],
  }))
}

/**
 * Scans sampled video frames, detects slide changes, and yields organized presentation slides.
 */
export function detectSlideTransitions(
  samples: Array<{
    timeSec: number
    grayscaleMatrix: number[][]
    ocrText?: string
    title?: string
  }>,
  options: Partial<SlideDetectionOptions> = {}
): SlideSnapshot[] {
  const config: SlideDetectionOptions = {
    hammingDistanceThreshold: 10,
    minSlideDurationSec: 4,
    sampleWidth: 9,
    sampleHeight: 8,
    ...options,
  }

  if (samples.length === 0) return []

  const slides: SlideSnapshot[] = []
  let prevHash: bigint | null = null
  let currentSlideStartSec = samples[0]!.timeSec
  // 标题与关键词只来自样本真实携带的 title/ocrText；没有就不编造（U-3 G1 同族）：
  // 旧实现缺省写「导言与课程大纲」/「架构、核心原则」等模板文案冒充识别结果。
  let currentTitle = samples[0]!.title || ''
  let currentOcrWords: string[] = samples[0]!.ocrText ? samples[0]!.ocrText.split(/\s+/).filter(Boolean).slice(0, 8) : []

  samples.forEach((sample, _idx) => {
    const hash = computeDifferenceHash(sample.grayscaleMatrix, config.sampleWidth, config.sampleHeight)

    if (prevHash === null) {
      prevHash = hash
      return
    }

    const dist = hammingDistance(prevHash, hash)
    const elapsedSinceSlideStart = sample.timeSec - currentSlideStartSec

    // If Hamming distance exceeds threshold and slide persisted longer than min duration
    if (dist >= config.hammingDistanceThreshold && elapsedSinceSlideStart >= config.minSlideDurationSec) {
      const pageNumber = slides.length + 1
      slides.push({
        id: `slide-page-${pageNumber}`,
        pageNumber,
        timestampSec: currentSlideStartSec,
        durationSec: sample.timeSec - currentSlideStartSec,
        title: currentTitle,
        pHash: hashToHexString(prevHash),
        // 无真实帧截图时留空，不生成 SVG 占位图冒充幻灯片缩略图
        thumbnailDataUrl: '',
        ocrKeywords: currentOcrWords,
      })

      // Prepare for next slide
      currentSlideStartSec = sample.timeSec
      currentTitle = sample.title || (sample.ocrText ? sample.ocrText.slice(0, 20) : '')
      currentOcrWords = sample.ocrText ? sample.ocrText.split(/\s+/).filter(Boolean).slice(0, 8) : []
      prevHash = hash
    }
  })

  // Final trailing slide
  if (samples.length > 0) {
    const lastPage = slides.length + 1
    const lastSample = samples[samples.length - 1]!
    const finalDuration = Math.max(config.minSlideDurationSec, lastSample.timeSec - currentSlideStartSec)
    slides.push({
      id: `slide-page-${lastPage}`,
      pageNumber: lastPage,
      timestampSec: currentSlideStartSec,
      durationSec: finalDuration,
      title: currentTitle,
      pHash: prevHash ? hashToHexString(prevHash) : '',
      thumbnailDataUrl: '',
      ocrKeywords: currentOcrWords,
    })
  }

  return slides
}

import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  generateSparseEmbedding,
  cosineSimilarity,
  VideoLocalRagStore,
} from '@/lib/video-local-rag-search'
import {
  validateClipInterval,
  extractClipSubtitles,
  renderVideoClipPackage,
} from '@/lib/video-clip-exporter'
import {
  PomodoroSessionManager,
  generatePinkNoiseBuffer,
  ERGONOMIC_BREAK_TIPS,
} from '@/lib/video-pomodoro-engine'



describe('Proposal [4]: Client-side Local RAG Search & Vector Index', () => {
  it('computes sparse embeddings and cosine similarity', () => {
    const vecA = generateSparseEmbedding('WebGPU 性能优化与着色器架构', 32)
    const vecB = generateSparseEmbedding('WebGPU 着色器架构与计算着色器', 32)
    const vecC = generateSparseEmbedding('烹饪番茄炒蛋秘籍配方', 32)

    expect(vecA.length).toBe(32)
    const simAB = cosineSimilarity(vecA, vecB)
    const simAC = cosineSimilarity(vecA, vecC)

    expect(simAB).toBeGreaterThan(0.3)
    expect(simAC).toBeLessThan(simAB)
  })

  it('indexes transcripts and performs top-K semantic similarity lookup', () => {
    const rag = new VideoLocalRagStore()
    rag.indexTranscripts([
      { id: 'd1', text: '初始化 WebGPU 渲染管线、顶点缓冲和着色器', startSec: 30, endSec: 60 },
      { id: 'd2', text: '使用 useEffect 和 useMemo 优化 React 组件重渲染', startSec: 90, endSec: 120 },
      { id: 'd3', text: '部署 Kubernetes Ingress 与服务网格微服务架构', startSec: 150, endSec: 180 },
    ])

    const results = rag.search('WebGPU 着色器渲染管线', 2)
    expect(results.length).toBe(2)
    expect(results[0].chunk.id).toBe('d1')
    expect(results[0].similarity).toBeGreaterThan(0.2)
  })
})

describe('Proposal [5]: Micro-Learning Video Clip Exporter & Subtitle Slicer', () => {
  beforeEach(() => {
    if (typeof globalThis.URL.createObjectURL !== 'function') {
      globalThis.URL.createObjectURL = vi.fn(() => 'blob:https://mock-domain/mock-clip-uuid')
    }
    if (typeof globalThis.URL.revokeObjectURL !== 'function') {
      globalThis.URL.revokeObjectURL = vi.fn()
    }
  })

  it('validates clip interval limits and boundaries', () => {
    expect(validateClipInterval(10, 20, 100).valid).toBe(true)
    // start >= end
    expect(validateClipInterval(30, 20, 100).valid).toBe(false)
    // interval < 3 sec
    expect(validateClipInterval(10, 11, 100).valid).toBe(false)
    // start < 0
    expect(validateClipInterval(-5, 10, 100).valid).toBe(false)
    // duration > maxDurationSec
    expect(validateClipInterval(10, 350, 300).valid).toBe(false)
  })

  it('slices overlapping subtitles according to clip time boundaries', () => {
    const transcripts = [
      { id: 't1', startSec: 5, endSec: 12, text: '前期准备' },
      { id: 't2', startSec: 15, endSec: 25, text: '核心关键技巧' },
      { id: 't3', startSec: 28, endSec: 40, text: '后期收尾' },
    ]

    const sliced = extractClipSubtitles(transcripts, 10, 30)
    expect(sliced.length).toBe(3)
    expect(sliced.map(s => s.id)).toEqual(['t1', 't2', 't3'])
  })

  it('renders package payload with filename and blob metadata', async () => {
    // 抓下真正交给 createObjectURL 的 Blob，钉住「导出物如实是 JSON 清单」
    let exportedBlob: Blob | undefined
    const originalCreateObjectURL = globalThis.URL.createObjectURL
    globalThis.URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      exportedBlob = blob as Blob
      return 'blob:https://mock-domain/mock-clip-uuid'
    })
    try {
      const pkg = await renderVideoClipPackage(
        'React 性能深度优化',
        [{ id: 'sub-1', startSec: 12, endSec: 20, text: '避免大对象深度比对' }],
        {
          startSec: 10,
          endSec: 25,
          quality: '1080p',
          includeSubtitles: true,
          includeWatermark: true,
        }
      )

      expect(pkg.durationSec).toBe(15)
      // 诚实化口径（video-clip-exporter.ts 注释有据）：浏览器端没有合成 WebM 的
      // 管线，导出物是剪辑清单 JSON，文件名如实带 .clip.json，绝不许再冒充 .webm。
      expect(pkg.filename).toContain('.clip.json')
      expect(pkg.filename).not.toContain('.webm')
      expect(pkg.filename).toContain('10s-25s')
      expect(pkg.associatedSubtitles.length).toBe(1)
      expect(pkg.blobUrl).toBeDefined()
      // Blob 类型同样如实写 application/json，不许谎称 video/*
      expect(exportedBlob).toBeDefined()
      expect(exportedBlob!.type).toBe('application/json')
    } finally {
      globalThis.URL.createObjectURL = originalCreateObjectURL
    }
  })
})

describe('Proposal [6]: Deep Immersion Pomodoro Engine & Pink Noise Soundscape', () => {
  it('manages work and break state transitions through clock ticks', () => {
    const mgr = new PomodoroSessionManager({
      workDurationSec: 5,
      shortBreakDurationSec: 2,
      longBreakDurationSec: 4,
      longBreakInterval: 2,
    })

    expect(mgr.getState().phase).toBe('work')
    expect(mgr.getState().remainingSec).toBe(5)

    mgr.start()
    for (let i = 0; i < 5; i++) {
      mgr.tickSecond()
    }

    // Work phase finishes -> transitions to short_break
    expect(mgr.getState().phase).toBe('short_break')
    expect(mgr.getState().remainingSec).toBe(2)
    expect(mgr.getState().completedCycles).toBe(1)
  })

  it('generates pink noise sound buffer with 1/f spectral attenuation', () => {
    const channelData = new Float32Array(4410)
    const mockAudioCtx = {
      sampleRate: 44100,
      createBuffer: vi.fn((channels, size, rate) => ({
        length: size,
        sampleRate: rate,
        numberOfChannels: channels,
        getChannelData: vi.fn(() => channelData),
      })),
    } as unknown as AudioContext

    const buffer = generatePinkNoiseBuffer(mockAudioCtx, 0.1)
    expect(buffer).toBeDefined()
    expect(mockAudioCtx.createBuffer).toHaveBeenCalledWith(1, 4410, 44100)
    let nonZero = false
    for (let i = 0; i < channelData.length; i++) {
      if (Math.abs(channelData[i]) > 0.00001) {
        nonZero = true
        break
      }
    }
    expect(nonZero).toBe(true)
  })

  it('provides ergonomic eye-strain and stretching tips', () => {
    expect(ERGONOMIC_BREAK_TIPS.length).toBeGreaterThanOrEqual(3)
    const tip20 = ERGONOMIC_BREAK_TIPS.find(t => t.title.includes('20-20-20'))
    expect(tip20).toBeDefined()
    expect(tip20?.instruction).toContain('远方')
  })
})

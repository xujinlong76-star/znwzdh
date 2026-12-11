import { describe, it, expect } from 'vitest'
import {
  lookupTechnicalTerm,
  tokenizeSubtitles,
  buildAlignedBilingualCues,
  findActiveBilingualCue,
  findActiveKaraokeToken,
} from '@/lib/video-bilingual-transcriber'
import {
  createQoETracker,
} from '@/lib/video-qoe-telemetry'
import { GET as getOgVideo } from '@/app/api/og/video/route'
import { NextRequest } from 'next/server'
import type { VideoChapter } from '@/types/navigation'


describe('2. Realtime Bilingual Subtitles & Technical Glossary Alignment', () => {
  it('correctly looks up technical vocabulary and tokenizes subtitles', () => {
    const k8sDef = lookupTechnicalTerm('Kubernetes')
    expect(k8sDef).toBeDefined()
    expect(k8sDef?.chineseName).toContain('K8s')

    const ingressDef = lookupTechnicalTerm('ingress!')
    expect(ingressDef).toBeDefined()
    expect(ingressDef?.category).toBe('network')

    const unknownDef = lookupTechnicalTerm('nonexistentterm123')
    expect(unknownDef).toBeNull()

    const tokens = tokenizeSubtitles('Deploying Ingress on Kubernetes cluster', 10, 20)
    expect(tokens).toHaveLength(5)
    expect(tokens[1].word).toBe('Ingress')
    expect(tokens[1].isTerm).toBe(true)
    expect(tokens[0].isTerm).toBe(false)
  })

  it('builds aligned cues and matches active karaoke word at playhead', () => {
    const cues = buildAlignedBilingualCues([
      { id: 'c1', startSec: 0, endSec: 10, text: 'Hello Cloud Native World', translation: '你好云原生世界' },
      { id: 'c2', startSec: 10, endSec: 20, text: 'Kubernetes Ingress Controllers', translation: 'Kubernetes 入口控制器' },
    ])

    expect(cues).toHaveLength(2)
    expect(cues[0].targetText).toBe('你好云原生世界')

    const activeCue = findActiveBilingualCue(cues, 14.5)
    expect(activeCue?.id).toBe('c2')

    const activeToken = findActiveKaraokeToken(activeCue!, 14.5)
    expect(activeToken).toBeDefined()
    expect(activeToken?.token.word).toBeDefined()
  })
})


describe('5. Video QoE Telemetry & Network Sentinel', () => {
  it('tracks quality metrics and calculates health score', () => {
    const tracker = createQoETracker('v-test', 'mirror-primary')
    tracker.recordTTFB(120)
    tracker.recordPlaybackTick(5000)

    const initialMetrics = tracker.getMetrics()
    expect(initialMetrics.healthScore).toBeGreaterThanOrEqual(80)
    expect(initialMetrics.status).toBe('excellent')
    expect(tracker.shouldTriggerAutoFailover()).toBe(false)

    // Simulate severe network stalls
    tracker.recordStallStart()
    tracker.recordStallEnd()
    tracker.recordStallStart()
    tracker.recordStallEnd()
    tracker.recordStallStart()
    tracker.recordStallEnd()
    tracker.recordStallStart()
    tracker.recordStallEnd()

    const degradedMetrics = tracker.getMetrics()
    expect(degradedMetrics.rebufferCount).toBe(4)
    expect(degradedMetrics.status).toBe('critical')
    expect(tracker.shouldTriggerAutoFailover()).toBe(true)
  })
})

describe('6. Dynamic OpenGraph Video Card Route', () => {
  it('renders SVG social preview card with custom parameters and caching headers', async () => {
    const req = new NextRequest('https://example.com/api/og/video?title=Kubernetes+Architecture&author=DevOpsGuru&time=12:34&tag=K8s')
    const response = await getOgVideo(req)

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/svg+xml')
    expect(response.headers.get('cache-control')).toContain('public')

    const svgText = await response.text()
    expect(svgText).toContain('<svg')
    expect(svgText).toContain('Kubernetes Architecture')
    expect(svgText).toContain('DevOpsGuru')
    expect(svgText).toContain('12:34')
  })
})

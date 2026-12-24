import { describe, it, expect } from 'vitest'
import {
  buildWorkspaceFromCourse,
  exportToGistPayload,
} from '@/lib/video-workspace-bundler'
import {
  buildBilingualTranscripts,
  formatToWebVTT,
  formatToSRT,
} from '@/lib/video-multilingual-translator'
import {
  isDocumentPipSupported,
  createDocumentPipController,
} from '@/lib/video-document-pip'



describe('Proposal [3]: Course Project Workspace Bundler & Git Gist Exporter', () => {
  it('bundles multi-file workspace with README, package.json, Dockerfile and source code', () => {
    const workspace = buildWorkspaceFromCourse({
      courseTitle: 'Fullstack Microservices Lab',
      videoId: 'v-lab-01',
      milestoneCodeSnippets: [
        { title: 'Server Entrypoint', code: 'const express = require("express")', language: 'javascript' },
        { title: 'K8s Ingress', code: 'apiVersion: networking.k8s.io/v1', language: 'yaml' },
      ],
      notesList: [
        { userNote: 'Remember to tune connection pool size.' },
      ],
    })

    expect(workspace.files['README.md']).toBeDefined()
    expect(workspace.files['package.json']).toBeDefined()
    expect(workspace.files['Dockerfile']).toBeDefined()
    expect(workspace.files['src/milestone_1.js']).toBeDefined()
    expect(workspace.files['src/milestone_2.yaml']).toBeDefined()
    expect(workspace.totalBytes).toBeGreaterThan(100)
  })

  it('converts bundled workspace to valid GitHub Gist API payload format', () => {
    const workspace = buildWorkspaceFromCourse({
      courseTitle: 'DevOps Lab',
      videoId: 'v-01',
    })
    const payload = exportToGistPayload(workspace)
    expect(payload.public).toBe(false)
    expect(Object.keys(payload.files).length).toBeGreaterThan(0)
    for (const key of Object.keys(payload.files)) {
      expect(key).not.toContain('/')
    }
  })
})

describe('Proposal [4]: Multilingual Subtitle Translator & WebVTT/SRT Serializer', () => {
  it('constructs synchronized bilingual subtitle lines from real translations only', () => {
    const items = [
      { id: 't1', startSec: 0, endSec: 10, text: '微服务架构导读', translation: 'Microservices architecture intro' },
      { id: 't2', startSec: 10, endSec: 25, text: '高并发设计实践' },
      { id: 't3', startSec: 25, endSec: 40, text: '容器编排基础', translation: 'Container orchestration basics' },
    ]
    const bilingual = buildBilingualTranscripts(items)
    // 没有真实译文的行不被“翻译”出来（此前是 6 词词典 + [EN] 前缀假装翻译）
    expect(bilingual).toHaveLength(2)
    expect(bilingual[0].originalText).toBe('微服务架构导读')
    expect(bilingual[0].translatedText).toBe('Microservices architecture intro')
    expect(bilingual[1].id).toBe('t3')
  })

  it('formats transcript items into standard WebVTT and SRT formats', () => {
    const items = [
      { id: 't1', startSec: 5, endSec: 12.5, text: '容器编排基础' },
    ]
    const vtt = formatToWebVTT(items)
    expect(vtt).toContain('WEBVTT')
    expect(vtt).toContain('00:00:05.000 --> 00:00:12.500')
    expect(vtt).toContain('容器编排基础')

    const srt = formatToSRT(items)
    expect(srt).toContain('00:00:05,000 --> 00:00:12,500')
  })
})

describe('Proposal [5]: Chrome Document Picture-in-Picture Controller', () => {
  it('detects Document PiP API support safely', () => {
    expect(typeof isDocumentPipSupported()).toBe('boolean')
  })

  it('creates Document PiP controller with open, close, and state tracking', () => {
    const controller = createDocumentPipController({ width: 400, height: 200 })
    expect(controller.isOpen()).toBe(false)
    expect(controller.getWindow()).toBeNull()
    controller.close()
  })
})


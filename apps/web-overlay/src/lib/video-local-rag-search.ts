import type { VideoTranscriptItem } from '@/types/navigation'
import { cosineSimilarity } from '@/lib/client-vector-search'

// 余弦相似度单点实现在 core（client-vector-search，经 core 镜像机制同步到
// @/lib/client-vector-search），此处只再导出，不再保留本地副本。
// 旧本地版不算范数、直接 clamp 点积到 [0,1]，与 core 语义分叉
// （2026-12-03 深度研究 P0-1 收敛）。调用方前置条件核对：本模块所有向量
// 均由 generateSparseEmbedding 生成（32 维、L2 归一化、分量非负；空文本
// 为零向量），归一化非负向量上真余弦与旧 clamp 点积恒等，零向量两版
// 均返回 0，故收敛不改变 VideoLocalRagStore.search 的实际结果。
export { cosineSimilarity }

interface VectorDocumentChunk {
  id: string
  startSec: number
  endSec: number
  text: string
  vector: number[]
  category: 'transcript' | 'code' | 'note'
}

export interface RagSearchResult {
  chunk: VectorDocumentChunk
  similarity: number
  explanation: string
}

/**
 * Generates a normalized 32-dimensional TF-IDF/N-gram hash vector from a text string.
 */
export function generateSparseEmbedding(text: string, dimensions: number = 32): number[] {
  const vector = new Array(dimensions).fill(0)
  const clean = text.toLowerCase()
  if (!clean.trim()) return vector

  // Hash character trigrams
  for (let i = 0; i < clean.length - 2; i++) {
    const gram = clean.slice(i, i + 3)
    let h = 0
    for (let c = 0; c < gram.length; c++) {
      h = ((h << 5) - h) + gram.charCodeAt(c)
      h = h & h
    }
    const idx = Math.abs(h) % dimensions
    vector[idx] += 1
  }

  // L2 Normalization
  let sumSq = 0
  for (let i = 0; i < dimensions; i++) {
    sumSq += vector[i] * vector[i]
  }
  const norm = Math.sqrt(sumSq)
  if (norm > 0) {
    for (let i = 0; i < dimensions; i++) {
      vector[i] = vector[i] / norm
    }
  }

  return vector
}

/**
 * In-memory Vector RAG Store indexing video knowledge.
 */
export class VideoLocalRagStore {
  private chunks: VectorDocumentChunk[] = []

  // 给字幕建本地稀疏向量索引：每条字幕生成向量块供检索
  indexTranscripts(transcripts: VideoTranscriptItem[]): void {
    this.chunks = transcripts.map((t) => ({
      id: t.id,
      startSec: t.startSec,
      endSec: t.endSec,
      text: t.text,
      vector: generateSparseEmbedding(t.text),
      category: 'transcript',
    }))
  }

  // 给字幕加一条代码片段索引：代码文本生成向量，类别记 code，时长窗口 60 秒
  addCodeSnippet(id: string, timeSec: number, codeText: string): void {
    this.chunks.push({
      id,
      startSec: timeSec,
      endSec: timeSec + 60,
      text: codeText,
      vector: generateSparseEmbedding(codeText),
      category: 'code',
    })
  }

  /**
   * 在字幕/代码索引里检索最相关的前 N 段：余弦相似度排序，附跳转或复制建议。
   * @param query 查询文本
   * @param topK 返回条数，默认 3
   * @returns 检索结果（含命中块、相似度与建议文案）
   */
  search(query: string, topK: number = 3): RagSearchResult[] {
    const queryVec = generateSparseEmbedding(query)
    const results: Array<{ chunk: VectorDocumentChunk; sim: number }> = []

    for (const chunk of this.chunks) {
      const sim = cosineSimilarity(queryVec, chunk.vector)
      results.push({ chunk, sim })
    }

    results.sort((a, b) => b.sim - a.sim)

    return results.slice(0, topK).map(({ chunk, sim }) => {
      let advice = '相关原文字幕已定位，可点击时间戳直接跳转到该时刻。'
      if (chunk.category === 'code') {
        advice = '相关代码块已被检索到，可点击复制或发送至沙箱。'
      }
      return {
        chunk,
        similarity: Math.round(sim * 100) / 100,
        explanation: advice,
      }
    })
  }
}

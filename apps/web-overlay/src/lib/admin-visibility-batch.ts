/**
 * 管理台链接巡检批量处置分片（复扫 2026-12-12）。
 *
 * 后端 visibility 接口单批上限 200，坏站清单默认可达 1000 条——
 * 全选整批提交必 400。分片逻辑抽成纯函数真跑行为测试，
 * 不再只靠源码字符串断言守卫（字符串在、逻辑错了也测不出来）。
 */

/** 接口单批上限（后端 VisibilityBody max 200） */
export const VISIBILITY_BATCH_SIZE = 200

/** 按单批上限切分 siteIds，保序、不丢不重；空清单返回空数组。 */
export function chunkSiteIds(siteIds: string[], batchSize: number = VISIBILITY_BATCH_SIZE): string[][] {
  const size = Math.max(1, Math.trunc(batchSize) || VISIBILITY_BATCH_SIZE)
  const chunks: string[][] = []
  for (let i = 0; i < siteIds.length; i += size) {
    chunks.push(siteIds.slice(i, i + size))
  }
  return chunks
}

export type VisibilityBatchResult =
  | { ok: true; updated: number }
  | { ok: false; updated: number; error: string }

/**
 * 逐片顺序提交批量处置：中途失败停在失败片（后面的片不再发），
 * 已成功的片如实计入 updated，不谎报全成也不吞掉部分成功。
 */
export async function runVisibilityBatches(
  siteIds: string[],
  visible: boolean,
  sendBatch: (siteIds: string[], visible: boolean) => Promise<{ updated: number }>,
): Promise<VisibilityBatchResult> {
  let updated = 0
  for (const chunk of chunkSiteIds(siteIds)) {
    try {
      const res = await sendBatch(chunk, visible)
      updated += res.updated
    } catch (err) {
      return { ok: false, updated, error: err instanceof Error ? err.message : '操作失败' }
    }
  }
  return { ok: true, updated }
}

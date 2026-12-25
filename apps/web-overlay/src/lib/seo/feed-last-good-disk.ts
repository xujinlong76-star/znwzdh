import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { feedLastGood, type FeedLastGoodSnapshot } from './feed-last-good'

/**
 * feed.xml last-good 落盘兜底（2026-12-26 P1b，5368/5389）。
 *
 * 病灶：进程内快照（feed-last-good.ts）重启即失，中枢降级期重启后
 * 首访必 503 且要等首次成功才自愈——正是生产降级场景。成功生成即
 * 原子落盘一份，冷启动失败时读盘回旧版并回填内存。
 *
 * 诚实边界：env NAVHUB_FEED_LAST_GOOD_DIR 未配时默认 tmpdir，只保
 * 「进程重启」，不保「部署换目录/机器重启」；要保部署后冷启动，
 * 生产须把该 env 指向发布目录之外的持久可写目录（部署前置门，
 * 未核实前不许宣称根治冷启动）。sitemap last-good 同为纯进程内，
 * 落盘无现成实现可抄，本文件为新设计。
 *
 * 纪律不变：空/超大 XML 不落盘、不覆盖好快照；按 origin 分文件
 * （sha256 文件名防路径穿越与串域名）；损坏/超龄/串域名一律当
 * 无快照；落盘失败自吞，绝不阻塞或拖垮成功响应。
 */

const MAX_XML_BYTES = 2 * 1024 * 1024
// 超龄宁可 503，也不把一周前的 feed 当现行版发给聚合器
const MAX_AGE_MS = 7 * 24 * 3600_000
// storedAt 明显在未来（时钟回拨/文件被改）同样不可信
const MAX_FUTURE_SKEW_MS = 60_000

function snapshotDir(): string {
  return process.env.NAVHUB_FEED_LAST_GOOD_DIR?.trim() || join(tmpdir(), 'navhub-feed-last-good')
}

function fileFor(origin: string): string {
  return join(snapshotDir(), createHash('sha256').update(origin).digest('hex') + '.json')
}

// 落盘失败节流日志：同 route 的 feed_unavailable 口径，只打错误类型
let lastPersistLogAt = 0
function logPersistFailed(err: unknown): void {
  const now = Date.now()
  if (now - lastPersistLogAt < 60_000) return
  lastPersistLogAt = now
  console.error(
    JSON.stringify({
      event: 'feed_last_good_persist_failed',
      errName: err instanceof Error ? err.name : typeof err,
    }),
  )
}

/**
 * 成功生成的 feed 原子落盘（tmp + rename，读方永不见半截文件）。
 * @param origin 站点根地址（快照分键）
 * @param xml 完整 RSS XML
 */
export async function persistFeedLastGood(origin: string, xml: string): Promise<void> {
  if (!xml.trim() || Buffer.byteLength(xml, 'utf8') > MAX_XML_BYTES) return
  const target = fileFor(origin)
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await mkdir(snapshotDir(), { recursive: true })
    await writeFile(tmp, JSON.stringify({ origin, storedAt: Date.now(), xml }), 'utf8')
    await rename(tmp, target)
  } catch (err) {
    logPersistFailed(err)
    await rm(tmp, { force: true }).catch(() => {})
  }
}

/**
 * 冷启动读盘快照：校验通过才回填内存并返回，任一校验失败当无快照。
 * @param origin 站点根地址（须与快照内 origin 逐字一致）
 * @returns 快照或 null
 */
export async function loadFeedLastGood(origin: string): Promise<FeedLastGoodSnapshot | null> {
  try {
    const raw = await readFile(fileFor(origin), 'utf8')
    // JSON 转义后体积上限放宽 1.5 倍，仍防把任意大文件读进内存解析
    if (raw.length > MAX_XML_BYTES * 1.5) return null
    const snap = JSON.parse(raw) as { origin?: unknown; storedAt?: unknown; xml?: unknown }
    if (snap.origin !== origin || typeof snap.storedAt !== 'number' || typeof snap.xml !== 'string') {
      return null
    }
    const head = snap.xml.trimStart()
    if (!head.startsWith('<?xml') && !head.startsWith('<rss')) return null
    const age = Date.now() - snap.storedAt
    if (age > MAX_AGE_MS || age < -MAX_FUTURE_SKEW_MS) return null
    feedLastGood.set(origin, snap.xml, snap.storedAt)
    return { xml: snap.xml, storedAt: snap.storedAt }
  } catch {
    return null
  }
}

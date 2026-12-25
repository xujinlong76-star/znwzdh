import { createHash, timingSafeEqual } from 'node:crypto'
import { NextResponse, type NextRequest } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { invalidateContentCache } from '@/lib/github'
import { invalidateHomeAnonymousCache } from '@/lib/home-anonymous-cache'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。
// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

const MAX_REVALIDATE_ITEMS = 20
const VALID_TAG_RE = /^[a-z0-9:_-]{1,64}$/i

// 常量时间比较密钥，避免时序攻击
function secretMatches(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

/**
 * P1-3 按需再验证入口：
 * 供后台脚本或中枢写库完成后主动触发首页与分类缓存失效，
 * 配合 page.tsx 的 ISR revalidate=60 实现「平时低轮询、变更秒级生效」。
 *
 * 鉴权：必须配置环境变量 `NAVHUB_REVALIDATE_SECRET`，请求头带 `x-revalidate-secret` 匹配。
 */
export async function POST(req: NextRequest) {
  const secret = (process.env.NAVHUB_REVALIDATE_SECRET || '').trim()
  if (!secret) {
    return NextResponse.json(
      { ok: false, error: 'NAVHUB_REVALIDATE_SECRET 未配置' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }
  const provided = req.headers.get('x-revalidate-secret') || ''
  if (!provided || !secretMatches(provided, secret)) {
    return NextResponse.json(
      { ok: false, error: 'Unauthorized' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  let body: { paths?: unknown; tags?: unknown } = {}
  try {
    body = (await req.json()) as { paths?: unknown; tags?: unknown }
  } catch {
    // 空 body 时默认刷新首页与 hub tag
  }

  const rawTags = Array.isArray(body.tags) && body.tags.length > 0 ? body.tags.slice(0, MAX_REVALIDATE_ITEMS) : [HUB_CACHE_TAG]
  const rawPaths = Array.isArray(body.paths) && body.paths.length > 0 ? body.paths.slice(0, MAX_REVALIDATE_ITEMS) : ['/']

  const revalidatedTags: string[] = []
  for (const tag of rawTags) {
    if (typeof tag === 'string' && (tag === HUB_CACHE_TAG || VALID_TAG_RE.test(tag))) {
      revalidateTag(tag, 'max')
      revalidatedTags.push(tag)
    }
  }
  // 进程内 contentCache（getFileContent 的 Map 缓存）不随 revalidatePath
  // 失效：中枢直写（不经 Web commitFile）后，播放器 ?id= 选片等读路径
  // 仍会拿到写前快照（2026-12-09 CI 实证：种子已入目录，player 仍选
  // 旧视频）。按需再验证的语义是「下一次读必须是新数据」，故一并清
  // 进程内缓存；下一次 getFileContent 会实时回源中枢。
  invalidateContentCache()
  invalidateHomeAnonymousCache()

  const revalidatedPaths: string[] = []
  for (const p of rawPaths) {
    if (typeof p === 'string' && p.startsWith('/') && !p.startsWith('//') && p.length <= 128) {
      revalidatePath(p)
      revalidatedPaths.push(p)
    }
  }

  return NextResponse.json(
    { ok: true, revalidatedTags, revalidatedPaths, at: Date.now() },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

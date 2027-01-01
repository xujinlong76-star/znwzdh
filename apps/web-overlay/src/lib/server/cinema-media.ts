import { cacheLife } from 'next/cache'
/**
 * 首页影院区首张海报的服务端读取（升级第 1 条：影院区 LCP）。
 *
 * 只在服务端用（本目录是服务端取数约定，客户端不要 import——node:fs 在
 * 浏览器 bundle 里不存在）。首张海报是独立 WebP 的同源 URL，只把这一张的元数据当
 * prop 传下去，首张 <img> 可直接渲染；其余 5 张图留在客户端懒加载，
 * 不进 RSC payload（整份 JSON 约 216KB，全传会把首页 flight 撑大）。
 *
 * 读不到 / 解析失败 / 形状不对一律返回 null，调用方退化为客户端 fetch
 *（影院组件原有逻辑），不弹错。文件是静态素材、内容不随请求变，成功
 * 结果进程内缓存一次；null 不缓存（见 getFirstDramaPoster），改图要重新
 * 部署，本就是静态资源同一节奏。
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { DramaPoster } from '@/lib/drama-sites'

// 类型守卫：未知值是否为剧集海报文案 JSON（key/title/宽高/非空 data 齐全）
function isDramaPoster(value: unknown): value is DramaPoster {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v.key === 'string' &&
    typeof v.title === 'string' &&
    typeof v.width === 'number' &&
    typeof v.height === 'number' &&
    typeof v.data === 'string' &&
    v.data.length > 0
  )
}

// 候选路径（按顺序试）：Next 服务端进程的 cwd 通常是应用目录
// （apps/web-overlay）；测试与根目录启动时回退到仓库根相对路径；
// 生产 standalone 镜像 cwd=/app、public 拷到 apps/web/public
// （docker/Dockerfile.web.slim），缺这一档时首张海报恒为 null、
// 首页 SSR 无海报（2026-12-16 线上实测，守卫 home-drama-cinema-ssr）。
const CANDIDATES = [
  join('public', 'drama-media.json'),
  join('apps', 'web', 'public', 'drama-media.json'),
  join('apps', 'web-overlay', 'public', 'drama-media.json'),
]

let cached: Promise<DramaPoster | null> | null = null

/** 首张海报（posters[0]），读不到返回 null（调用方退化为客户端 fetch）。 */
export async function getFirstDramaPoster(): Promise<DramaPoster | null> {
  'use cache'
  if (!cached) cached = readFirstPoster()
  const poster = await cached
  if (poster === null) {
    // 降级 null 短命（与首页 homeCacheLife 同口径 5/5/30）：原无条件
    // 300/3600/86400 把一次读不到钉住 expire=86400，且进程级 cached
    // Promise 永不失效——文件后来补上（挂载/拷贝修复）也要等进程重启
    // 首页 SSR 才有海报。清进程缓存让下一次调用重读，成功守原长档。
    cached = null
    cacheLife({ stale: 5, revalidate: 5, expire: 30 })
  } else {
    cacheLife({ stale: 300, revalidate: 3600, expire: 86400 })
  }
  return poster
}

// 按候选路径顺序读第一张剧集海报文案 JSON；读到文件但形状不对即返回 null，不再试下一路径
async function readFirstPoster(): Promise<DramaPoster | null> {
  for (const rel of CANDIDATES) {
    let raw: string
    try {
      raw = await readFile(join(/*turbopackIgnore: true*/ process.cwd(), rel), 'utf8')
    } catch {
      continue
    }
    // 文件读到了：解析失败或形状不对直接判 null，不再试下一路径
    //（同一份文件不会因路径不同而变形状）。
    try {
      const json = JSON.parse(raw) as { posters?: unknown }
      const first = Array.isArray(json?.posters) ? json.posters[0] : undefined
      return isDramaPoster(first) ? first : null
    } catch {
      return null
    }
  }
  return null
}

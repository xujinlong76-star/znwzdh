import { cacheLife } from 'next/cache'
/**
 * 首页短剧影院区首张海报的服务端读取。
 *
 * 只在服务端用（本目录是服务端取数约定，客户端不要 import——node:fs 在
 * 浏览器 bundle 里不存在）。首张海报是 data URI（约 40KB），只把这一张
 * 作为 cinemaInitial.poster 随 RSC 下发（其余 5 张图留在客户端
 * fetch('/drama-media.json') 时带回，不进 RSC payload）。
 *
 * ⚠ 口径更正（2026-12-16 视觉走查核实）：这张海报 **不会** 出现在首页
 * 首屏 SSR HTML 的 <img> 里。首页唯一的挂载点是 home-capsule-row.tsx 的
 * 短剧速览小窗 DramaMiniDialog——它走 dynamic({ ssr: false }) 且初始
 * dramaOpen=false 条件渲染（:48-51 / :331），所以：
 *   - 首页 SSR 输出里没有海报 <img>，也没有 short-drama section；
 *   - 用户点开「短剧速览」后才挂载 HomeDramaCinema（initial?.poster 是带
 *     data 的 DramaPoster，因此组件自身能直接渲染首图，不用等 JSON）；
 *   - 本函数返回的 poster 只是 RSC 数据 prop，不等于 SSR HTML 图片。
 * 想让它成为首页首屏 LCP 必须改入口架构（在海报胶囊/首屏 SSR 提前挂载），
 * 或改静态 URL 取图；那是组件行为变更，不在本次口径修正范围。
 *
 * 读不到 / 解析失败 / 形状不对一律返回 null，调用方退化为客户端 fetch
 *（影院组件原有逻辑），不弹错。文件是静态素材、内容不随请求变，进程内
 * 缓存一次读取结果；改图要重新部署，本就是静态资源同一节奏。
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
  cacheLife({ stale: 300, revalidate: 3600, expire: 86400 })
  if (!cached) cached = readFirstPoster()
  return cached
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

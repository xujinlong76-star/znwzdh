/**
 * GET /llms.txt —— 保留线上已有入口，防重部署后无声 404（#844）。
 *
 * 内容口径见 lib/seo/llms-txt.ts：只链 main 实有路由、不写易过期计数。
 * origin 走 siteOrigin() 唯一来源，与 canonical/sitemap/robots 同口径；
 * origin 不可得时返回 404 而非写死域名——写错域名比暂时没有更糟。
 */
import { siteOrigin } from '@/lib/seo/origin'
import { buildLlmsTxt } from '@/lib/seo/llms-txt'

export async function GET() {
  // siteOrigin() 在生产配置非法/非公网时抛错，须收敛为既有 404 口径，
  // 不裸奔成未捕获 500（与文件头「origin 不可得时返回 404」一致）。
  let origin: string | null = null
  try {
    origin = await siteOrigin()
  } catch {
    console.error('[llms.txt] origin rejected: invalid or non-public NAVHUB_SITE_URL')
  }
  if (!origin) {
    return new Response('site origin not configured', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }
  return new Response(buildLlmsTxt(origin), {
    status: 200,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=3600',
    },
  })
}

import { connection } from 'next/server'
import { siteOrigin } from '@/lib/seo/origin'
import { renderLlmsDocument } from '@/lib/seo/llms'

export async function GET() {
  // 确保按运行期环境变量/请求头解析 origin，避免被构建期 .env.local 固化为 localhost；
  // 正文组装仍由 renderLlmsDocument('use cache') 缓存 1 小时。
  await connection()
  const origin = (await siteOrigin()) ?? 'https://58q8.com'
  const text = await renderLlmsDocument(origin, false)
  return new Response(text, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, s-maxage=3600, stale-while-revalidate=86400',
    },
  })
}

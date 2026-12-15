import { connection } from 'next/server'
import { siteOrigin } from '@/lib/seo/origin'
import { renderLlmsDocument } from '@/lib/seo/llms'

export async function GET() {
  await connection()
  const origin = (await siteOrigin()) ?? 'https://58q8.com'
  const text = await renderLlmsDocument(origin, true)
  return new Response(text, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, s-maxage=3600, stale-while-revalidate=86400',
    },
  })
}

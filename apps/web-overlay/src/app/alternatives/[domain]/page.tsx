import type { Metadata } from 'next'
import SimilarDomainPage, {
  generateMetadata as similarGenerateMetadata,
} from '@/app/similar/[domain]/page'

export function generateStaticParams() {
  return [{ domain: '__cc-prerender__' }]
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ domain: string }>
}): Promise<Metadata> {
  const { domain } = await params
  const base = await similarGenerateMetadata({ params: Promise.resolve({ domain }) })
  const canonical = `/similar/${encodeURIComponent(domain.trim())}`
  return {
    title: base.title,
    description: base.description,
    alternates: { canonical },
    openGraph: base.openGraph,
    twitter: base.twitter,
  }
}

export default function AlternativesDomainPage({
  params,
}: {
  params: Promise<{ domain: string }>
}) {
  return <SimilarDomainPage params={params} />
}

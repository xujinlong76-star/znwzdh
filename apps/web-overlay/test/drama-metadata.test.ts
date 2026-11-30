import { afterAll, describe, expect, it, vi } from 'vitest'

// Network/config reads are external to the page's metadata contract. Keep the
// real shared metadata factory so partial OG objects cannot pass this test.
vi.mock('@/lib/github', () => ({ getFileContent: async () => null }))
vi.mock('@/lib/site-config-source', () => ({
  readSiteSettings: async () => ({ basic: { title: '山羊胡', ogImage: '' } }),
}))
vi.mock('../src/app/drama/drama-content-lazy', () => ({ DramaContentLazy: () => null }))

afterAll(() => { vi.unstubAllEnvs(); vi.resetModules() })

describe('/drama metadata', () => {
  it('supplies its canonical URL and a complete share card', async () => {
    vi.stubEnv('NAVHUB_SITE_URL', 'https://nav.example')
    const { generateMetadata } = await import('../src/app/drama/page')
    const result = await generateMetadata()
    expect(result.alternates?.canonical).toBe('/drama')
    expect(result.openGraph).toMatchObject({
      url: '/drama', type: 'website', siteName: '山羊胡', locale: 'zh_CN',
      images: [{ url: '/og-default.png', width: 1200, height: 630, alt: '山羊胡' }],
    })
    expect(result.twitter).toMatchObject({ card: 'summary_large_image' })
  })
})

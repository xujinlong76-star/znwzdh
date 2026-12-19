const CATALOG_PREFIX = '/marketplace/categories/all'
export const MARKETPLACE_CATALOG_PAGE_SIZE = 24
const MAX_CATALOG_PAGE = 250

export function marketplaceCatalogHref(page: number): string {
  return `${CATALOG_PREFIX}/${page}`
}

export function parseMarketplaceCatalogPage(value: string): number | null {
  // Single URL per page. Reject leading zeros and cap the offset before calling the hub.
  if (!/^[1-9][0-9]{0,2}$/.test(value)) return null
  const page = Number(value)
  return page <= MAX_CATALOG_PAGE ? page : null
}

export function marketplaceCatalogQuery(page: number, limit = MARKETPLACE_CATALOG_PAGE_SIZE): string {
  const offset = (page - 1) * MARKETPLACE_CATALOG_PAGE_SIZE
  // Unlike trending, "new" does not depend on ratings or the current time. The hub breaks ties by ID.
  return `/api/plugins?sort=new&limit=${limit}&offset=${offset}`
}

// The proxy probes just one row before rendering a deep page. A failed probe remains fail-open.
export function marketplaceCatalogIsMissing(status: number | null, payload: unknown, page: number): boolean {
  if (status !== 200 || page <= 1 || !payload || typeof payload !== 'object') return false
  const { items, total } = payload as { items?: unknown; total?: unknown }
  return Array.isArray(items) && items.length === 0 &&
    typeof total === 'number' && Number.isSafeInteger(total) && total >= 0 &&
    total <= (page - 1) * MARKETPLACE_CATALOG_PAGE_SIZE
}

type CatalogItem = { encodedSlug: string; name: string; description: string }
type CatalogPage =
  | { status: 'failed' | 'missing' | 'empty' }
  | { status: 'ok'; items: CatalogItem[]; previous: string | null; next: string | null }

export function marketplaceCatalogPage(payload: unknown, page: number): CatalogPage {
  if (!payload || typeof payload !== 'object') return { status: 'failed' }
  const { items, total } = payload as { items?: unknown; total?: unknown }
  if (!Array.isArray(items) || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) {
    return { status: 'failed' }
  }

  const offset = (page - 1) * MARKETPLACE_CATALOG_PAGE_SIZE
  if (marketplaceCatalogIsMissing(200, payload, page)) return { status: 'missing' }
  if (page === 1 && total === 0 && items.length === 0) return { status: 'empty' }
  // A temporarily inconsistent count or empty slice is not proof of a 404.
  if (total <= offset || items.length === 0) return { status: 'failed' }

  const seen = new Set<string>()
  const rows: CatalogItem[] = []
  for (const item of items.slice(0, MARKETPLACE_CATALOG_PAGE_SIZE)) {
    if (!item || typeof item !== 'object') continue
    const { slug, name, description } = item as Record<string, unknown>
    if (typeof slug !== 'string' || !slug || slug.length > 200 || slug === '.' || slug === '..' || seen.has(slug)) continue
    if (typeof name !== 'string' || !name.trim()) continue
    let encodedSlug: string
    try {
      encodedSlug = encodeURIComponent(slug)
    } catch {
      continue
    }
    seen.add(slug)
    rows.push({ encodedSlug, name: name.trim(), description: typeof description === 'string' ? description.trim().slice(0, 160) : '' })
  }
  if (rows.length === 0) return { status: 'failed' }

  return {
    status: 'ok',
    items: rows,
    previous: page > 1 ? marketplaceCatalogHref(page - 1) : null,
    next: page < MAX_CATALOG_PAGE && page * MARKETPLACE_CATALOG_PAGE_SIZE < total
      ? marketplaceCatalogHref(page + 1)
      : null,
  }
}

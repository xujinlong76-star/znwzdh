import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const inputPath = resolve(process.argv[2] ?? 'src/navsphere/content/navigation.json')
const data = JSON.parse(await readFile(inputPath, 'utf8'))

if (!Array.isArray(data.navigationItems)) {
  throw new Error('navigationItems must be an array')
}

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'ref',
  'ref_src',
  'source',
  'spm',
])

// 归一化 URL：去 hash、去 www、剥追踪参数、去尾斜杠，便于按同一地址去重；解析失败时退回小写去尾斜杠的原串
function normalizeUrl(raw) {
  try {
    const url = new URL(String(raw).trim())
    url.hash = ''
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '')
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(key.toLowerCase()) || key.toLowerCase().startsWith('utm_')) {
        url.searchParams.delete(key)
      }
    }
    url.pathname = url.pathname.replace(/\/+$/, '') || '/'
    return url.toString()
  } catch {
    return String(raw).trim().replace(/\/+$/, '').toLowerCase()
  }
}

// 归一化标题：NFKC + 小写 + 去括号内容 + 去分隔符，便于按标题去重
function normalizeTitle(raw) {
  return String(raw)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[\s·._\-—–/|]+/g, '')
}

const urlHits = new Map()
const titleHits = new Map()
const repeatedText = []
const leafSizes = []
const categoryCounts = []
let siteCount = 0

// 登记一条导航站：累计站数，按归一化 URL 与标题分别记录命中位置，并检出描述里重复出现的词组
function registerItem(item, categoryTitle, leafTitle) {
  siteCount++
  const location = `${categoryTitle} / ${leafTitle}`
  const urlKey = normalizeUrl(item.href)
  const titleKey = normalizeTitle(item.title)

  if (!urlHits.has(urlKey)) urlHits.set(urlKey, [])
  urlHits.get(urlKey).push({ id: item.id, title: item.title, href: item.href, location })

  if (!titleHits.has(titleKey)) titleHits.set(titleKey, [])
  titleHits.get(titleKey).push({ id: item.id, title: item.title, href: item.href, location })

  const repeated = String(item.description ?? '').match(/([\u4e00-\u9fff]{2,})\1/g)
  if (repeated) {
    repeatedText.push({
      id: item.id,
      title: item.title,
      location,
      phrases: [...new Set(repeated)],
      description: item.description,
    })
  }
}

for (const category of data.navigationItems) {
  const before = siteCount
  registerLeaf(category, '直接收录', category.items)
  for (const subCategory of category.subCategories ?? []) {
    registerLeaf(category, subCategory.title, subCategory.items)
  }
  categoryCounts.push({
    id: category.id,
    title: category.title,
    count: siteCount - before,
  })
}

// 登记一个叶子分类：空分类直接跳过，否则记录分类规模并逐条登记
function registerLeaf(category, leafTitle, items) {
  if (!Array.isArray(items) || items.length === 0) return
  leafSizes.push({
    category: category.title,
    leaf: leafTitle,
    count: items.length,
  })
  for (const item of items) registerItem(item, category.title, leafTitle)
}

const duplicateUrls = [...urlHits.values()].filter((hits) => hits.length > 1)
const duplicateTitles = [...titleHits.values()].filter(
  (hits) => hits.length > 1 && new Set(hits.map((hit) => normalizeUrl(hit.href))).size > 1,
)
const sparseLeaves = leafSizes.filter((leaf) => leaf.count < 4).sort((a, b) => a.count - b.count)

console.log(
  JSON.stringify(
    {
      inputPath,
      categories: data.navigationItems.length,
      leaves: leafSizes.length,
      sites: siteCount,
      categoryCounts,
      duplicateUrls,
      duplicateTitleVariants: duplicateTitles,
      repeatedText,
      sparseLeaves,
    },
    null,
    2,
  ),
)

if (duplicateUrls.length > 0 || repeatedText.length > 0) {
  process.exitCode = 1
}

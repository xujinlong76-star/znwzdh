/**
 * 分类页正文文案（2026-12-15，同行 SEO 研究落地）。
 *
 * 背景：分类页此前只有 hero 里一行描述，多数分类自带描述不足 30 字，
 * 站点列表之外没有可读正文——这是目录站最典型的「薄内容」形态。
 * 同行与搜索侧的共同修法是：2–3 段原创介绍 + 3 条 FAQ。
 *
 * 硬约束（与 lib/seo/site-description.ts 同一条红线）：
 * - 只用调用方传入的真实值（收录数、子分类名、代表站点、高频标签）；
 * - 不写「最好 / 第一 / 排名 / 评分 / 免费」这类无数据支撑的断言；
 * - 不生成 doorway 文案：话必须能帮用户判断，而不是堆关键词。
 *
 * 为什么不挂 FAQPage 结构化数据：Google 已于 2026-05-07 停用 FAQ 富摘要，
 * 百度则要求标记与可见内容强一致。这里只把 FAQ 写成页面可见内容（SSR HTML），
 * 供用户与 AI 引用，不为不存在的富摘要增加维护面。
 */

export type CategoryCopyInput = {
  /** 分类名（展示名） */
  name: string
  /** 父分类名；根分类传 null */
  parentName?: string | null
  /** 本分类收录站点数（子树聚合口径，与页头同一数字） */
  total: number
  /** 子分类名（根分类才有） */
  childNames?: string[]
  /** 同父的相邻分类名（叶子页用） */
  siblingNames?: string[]
  /** 代表站点标题（取列表前几个） */
  topSiteTitles?: string[]
  /** 本页高频标签 */
  topTags?: string[]
}

function clean(list: string[] | undefined, limit: number): string[] {
  return (list ?? [])
    .map((s) => (s ?? '').trim())
    .filter((s) => s.length > 0)
    .slice(0, limit)
}

/**
 * 分类介绍：2 段为主，父级存在时补 1 段归属说明。
 * total <= 0 时返回空数组（不写「0 个」和空话）。
 */
export function categoryIntroParagraphs(input: CategoryCopyInput): string[] {
  const name = (input.name ?? '').trim()
  if (!name || !Number.isFinite(input.total) || input.total <= 0) return []

  const children = clean(input.childNames, 4)
  const siblings = clean(input.siblingNames, 3)
  const tops = clean(input.topSiteTitles, 3)
  const tags = clean(input.topTags, 4)

  const paragraphs: string[] = []

  let first = `「${name}」分类当前收录 ${input.total} 个站点`
  if (children.length > 0) first += `，下面按主题分为 ${children.join('、')} 等子分类`
  if (tops.length > 0) first += `。列表里常见的站点包括 ${tops.join('、')}`
  first += '。'
  paragraphs.push(first)

  let second = '列表按站内收录顺序展示，可以用页面上的标签和关键词缩小范围；进入站点详情还能看到简介、标签与同类推荐。'
  if (tags.length > 0) second += `本页出现较多的标签是 ${tags.map((t) => `#${t}`).join('、')}，先从标签切入通常比逐页翻更快。`
  paragraphs.push(second)

  const parentName = (input.parentName ?? '').trim()
  if (parentName) {
    let third = `这个分类属于「${parentName}」`
    if (siblings.length > 0) third += `，与 ${siblings.join('、')} 等分类并列`
    third += '；如果这里没有合适的，可以回到上级分类或按标签继续找。'
    paragraphs.push(third)
  }

  return paragraphs
}

export type CategoryFaq = { question: string; answer: string }

/**
 * 分类 FAQ：固定 3 条，答案全部来自页面已有事实。
 * 问题写成用户真实会搜的问法，答案控制在 60 字内（百度建议 50 字内）。
 */
export function categoryFaqs(input: CategoryCopyInput): CategoryFaq[] {
  const name = (input.name ?? '').trim()
  if (!name || !Number.isFinite(input.total) || input.total <= 0) return []

  const children = clean(input.childNames, 3)
  const tags = clean(input.topTags, 3)

  const faqs: CategoryFaq[] = [
    {
      question: `「${name}」一共收录了多少个网站？`,
      answer: `本页统计为 ${input.total} 个（含子分类），数字取自站内目录的实时汇总。`,
    },
    {
      question: `怎么在「${name}」里快速找到合适的站点？`,
      answer: children.length > 0
        ? `先按子分类（${children.join('、')}）缩小范围，再用页内标签或搜索定位。`
        : tags.length > 0
          ? `用页内标签（如 ${tags.map((t) => `#${t}`).join('、')}）或搜索缩小范围，比逐页翻更快。`
          : '用页内标签或搜索缩小范围，再进详情看简介与同类推荐。',
    },
    {
      question: `「${name}」里的站点是怎么收录的？`,
      answer: '由目录编辑整理与投稿审核后入库，站点详情页标注简介与标签，可据此判断是否符合需要。',
    },
  ]

  return faqs
}
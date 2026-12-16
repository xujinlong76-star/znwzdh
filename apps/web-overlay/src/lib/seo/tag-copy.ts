/**
 * 标签页正文文案（2026-12-16，分类页正文同构的 SEO 落地）。
 *
 * 背景：站内 2906 个标签里 2545 条描述为空，标签页在 hero 之外只有站点卡片，
 * 属于目录站典型的「薄内容」形态。分类页已在 2026-12-15 补了「介绍 + FAQ」，
 * 这里用同一套约束给标签页补正文：2 段基于真实数字的介绍 + 3 条 FAQ。
 *
 * 硬约束（与 category-copy.ts 同一条红线）：
 * - 只用调用方传入的真实值（本页站点数、截断标记、代表站点、共现标签）；
 * - 不写「最好 / 第一 / 排名 / 评分 / 免费」这类无数据支撑的断言；
 * - 站点数被单次取数上限截断时如实写「本页列出 N 个（可能还有更多）」，
 *   不报假总数；
 * - total <= 0 不出文案。
 *
 * 不挂 FAQPage 结构化数据：Google 2026-05-07 已停用 FAQ 富摘要，
 * 百度要求标记与可见内容强一致，这里只做页面可见的 SSR 正文。
 */

export type TagCopyInput = {
  /** 标签展示名（resolve 得到的规范名） */
  name: string
  /** 本页列出的存活站点数（与页头同一数字） */
  total: number
  /** 站点数被单次取数上限截断（中枢回报 hasMore） */
  truncated?: boolean
  /** 代表站点标题（取列表前几个） */
  topSiteTitles?: string[]
  /** 共现相关标签（中枢返回，sharedSites 降序） */
  related?: Array<{ name: string; sharedSites?: number }>
}

export type TagFaq = { question: string; answer: string }

function clean(list: string[] | undefined, limit: number): string[] {
  return (list ?? [])
    .map((s) => (s ?? '').trim())
    .filter((s) => s.length > 0)
    .slice(0, limit)
}

function cleanRelated(
  related: TagCopyInput['related'],
  limit: number,
): Array<{ name: string; sharedSites?: number }> {
  return (related ?? [])
    .map((r) => ({
      name: (r?.name ?? '').trim(),
      sharedSites: typeof r?.sharedSites === 'number' ? r.sharedSites : undefined,
    }))
    .filter((r) => r.name.length > 0)
    .slice(0, limit)
}

/**
 * 标签介绍：2 段。第一段写清本页站点数与代表站点，第二段写共现标签与浏览路径。
 * total <= 0 时返回空数组（不写「0 个」和空话）。
 */
export function tagIntroParagraphs(input: TagCopyInput): string[] {
  const name = (input.name ?? '').trim()
  if (!name || !Number.isFinite(input.total) || input.total <= 0) return []

  const tops = clean(input.topSiteTitles, 3)
  const related = cleanRelated(input.related, 4)

  const paragraphs: string[] = []

  let first = input.truncated
    ? `「${name}」标签在本页列出 ${input.total} 个站点（可能还有更多）`
    : `「${name}」标签当前收录 ${input.total} 个站点`
  if (tops.length > 0) first += `，包括 ${tops.join('、')} 等`
  first += '。'
  paragraphs.push(first)

  let second =
    '列表里的站点都带有这个标签，可以用页内筛选框输入关键词缩小范围；进入站点详情还能看到简介、标签和同类推荐。'
  if (related.length > 0) {
    second += `同一批站点还常与 ${related.map((r) => `「${r.name}」`).join('、')} 等标签一起出现，想继续找可以沿着这些标签看。`
  }
  paragraphs.push(second)

  return paragraphs
}

/**
 * 标签 FAQ：固定 3 条，答案全部来自页面已有事实，长度 ≤70 字。
 */
export function tagFaqs(input: TagCopyInput): TagFaq[] {
  const name = (input.name ?? '').trim()
  if (!name || !Number.isFinite(input.total) || input.total <= 0) return []

  const related = cleanRelated(input.related, 3)

  const countAnswer = input.truncated
    ? `本页列出 ${input.total} 个站点，可能还有更多；数字来自站内目录的实时检索。`
    : `站内目录当前收录 ${input.total} 个站点，数字来自实时检索结果。`

  return [
    {
      question: `「${name}」标签下有多少个站点？`,
      answer: countAnswer,
    },
    {
      question: `怎么找更多和「${name}」相关的站点？`,
      answer:
        related.length > 0
          ? `可以沿着${related.map((r) => `「${r.name}」`).join('、')}等相关标签继续看，或用页内筛选缩小范围。`
          : '可以用页内筛选框输入关键词缩小范围，或回到标签云换一个主题看看。',
    },
    {
      question: '标签下的站点是怎么收录的？',
      answer: '由目录编辑整理与投稿审核后入库，站点详情页标注简介与标签，可据此判断是否符合需要。',
    },
  ]
}
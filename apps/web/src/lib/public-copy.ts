/**
 * 面向访客的文案收口：数据库里存量内容（专题描述、站内快讯）早期是按
 * 内部口径写的，字段名、表名、源码路径、内部路由直接露给用户，用户
 * 看不懂，也显得站点没做完。
 *
 * 这里只做定点替换已知的内部说法，不做宽泛改写：正常内容原样通过，
 * 已知泄漏短语换成用户能懂的说法。源头文案（seed / 内容稿）同步改，
 * 这一层保证存量数据在部署后立刻不再泄漏，不等数据迁移。
 */

const COLLECTION_EXACT: Record<string, string> = {
  '「开源」不再是一个类目：这里按 facets.pricing=open_source 承接，付费模式是分面属性而不是分类轴':
    '用免费开源工具替代常见付费软件，逐个挑过、可以直接上手',
  '「最新/热门」类目退役后的时效轴落地页：跨领域人工挑选，配合 /hot 排序使用':
    '站长跨领域人工挑选的近期好站，配合热度榜一起看',
}

const REPLACEMENTS: Array<[RegExp, string]> = [
  // 专题描述里的内部字段 / 路由
  [/facets\.pricing\s*=\s*open_source/g, '开源免费'],
  [/facets\.[a-z_]+\s*=\s*[a-z_]+/g, '对应筛选条件'],
  [/配合\s*\/hot\s*排序使用/g, '配合热度榜一起看'],
  [/参考\s*\/hot/g, '参考热度榜'],
  [/指向\s*\/scenes/g, '在场景页打开'],
  // 快讯里的表名 / 字段名 / 源码路径
  [/按 sites\.created_at 口径，/g, '按收录时间统计，'],
  [/sites\.status 为 broken 的共/g, '巡检确认打不开的共'],
  [/categories 表现有 (\d+) 行：parent_id 为空的一级分类 (\d+) 个，子分类 (\d+) 个/g, '分类共 $1 个：一级分类 $2 个，子分类 $3 个'],
  [/collections 表启用中的专题共/g, '正在展示的精选专题共'],
  [/场景清单（SCENE_PACKS）当前配置/g, '场景清单目前有'],
  [/health_ok 为 1 的 (\d+) 个，为 0 的 (\d+) 个/g, '巡检通过的 $1 个、待复核的 $2 个'],
  [/health_ok=0 不等于站点失效/g, '巡检未通过不等于站点失效'],
  [/（apps\/[^）]*）/g, ''],
  [/按库内实算：在架站点 (\d+) 个（deleted_at IS NULL）、分类节点 (\d+) 个/g, '发布时统计：在架站点 $1 个、分类 $2 个'],
  [/scene_submissions 表当前 0 条记录/g, '本期还没有收到场景投稿'],
  [/deleted_at IS NULL/g, '当前在架'],
  [/统计口径：[^。；]*/g, ''],
]

function applyReplacements(text: string): string {
  let out = text
  for (const [pattern, replacement] of REPLACEMENTS) {
    out = out.replace(pattern, replacement)
  }
  return out.replace(/\s{2,}/g, ' ').trim()
}

/** 专题描述：已知内部文案整句换用户说法，其余做定点清理。 */
export function humanizeCollectionDescription(
  description: string | null | undefined,
): string | null {
  if (!description) return null
  const exact = COLLECTION_EXACT[description.trim()]
  if (exact) return exact
  const cleaned = applyReplacements(description)
  return cleaned.length > 0 ? cleaned : null
}

/** 站内快讯标题/摘要：去掉表名、字段名与源码路径，保留数字与事实。 */
export function humanizeNewsCopy(text: string | null | undefined): string {
  if (!text) return ''
  return applyReplacements(text)
}

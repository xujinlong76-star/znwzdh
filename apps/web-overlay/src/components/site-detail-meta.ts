// 自 site-detail-view.tsx 抽出（file-line-ratchet 止增殖）：关系标签表与域名解析纯函数，行为不变。

export const RELATION_TYPE_LABEL: Record<string, { label: string; color: string; bg: string }> = {
  alternative: {
    label: '对标平替',
    color: 'text-amber-700 dark:text-amber-300',
    bg: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800',
  },
  complementary: {
    label: '生态搭配',
    color: 'text-indigo-700 dark:text-indigo-300',
    bg: 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800',
  },
  ecosystem: {
    label: '同技术生态',
    color: 'text-blue-700 dark:text-blue-300',
    bg: 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800',
  },
  part_of: {
    label: '套件组件',
    color: 'text-purple-700 dark:text-purple-300',
    bg: 'bg-purple-50 dark:bg-purple-950/40 border-purple-200 dark:border-purple-800',
  },
  upstream: {
    label: '核心依赖',
    color: 'text-rose-700 dark:text-rose-300',
    bg: 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800',
  },
  mirror: {
    label: '镜像分流',
    color: 'text-cyan-700 dark:text-cyan-300',
    bg: 'bg-cyan-50 dark:bg-cyan-950/40 border-cyan-200 dark:border-cyan-800',
  },
  related: {
    label: '关联项目',
    color: 'text-gray-700 dark:text-gray-300',
    bg: 'bg-gray-50 dark:bg-gray-950/40 border-gray-200 dark:border-gray-800',
  },
}

/** 域名：解析失败就原样返回，绝不因为脏 URL 把整页打挂 */
export function safeHostname(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

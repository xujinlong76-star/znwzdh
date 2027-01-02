// 自 site-detail-view.tsx 抽出（file-line-ratchet 止增殖）：关系标签表与域名解析纯函数，行为不变。

export const RELATION_TYPE_LABEL: Record<string, { label: string; color: string; bg: string }> = {
  alternative: {
    label: '对标平替',
    color: 'text-pinned-foreground',
    bg: 'bg-pinned/5 border-pinned/30',
  },
  complementary: {
    label: '生态搭配',
    color: 'text-category-foreground',
    bg: 'bg-category/10 border-category/30',
  },
  ecosystem: {
    label: '同技术生态',
    color: 'text-info-foreground',
    bg: 'bg-info/10 border-info/30',
  },
  part_of: {
    label: '套件组件',
    color: 'text-scene-ai-foreground',
    bg: 'bg-scene-ai/10 border-scene-ai/30',
  },
  upstream: {
    label: '核心依赖',
    color: 'text-scene-media-foreground',
    bg: 'bg-scene-media/10 border-scene-media/30',
  },
  mirror: {
    label: '镜像分流',
    color: 'text-sky-info-foreground',
    bg: 'bg-sky-info/10 border-sky-info/30',
  },
  related: {
    label: '关联项目',
    color: 'text-muted-foreground',
    bg: 'bg-muted border-border',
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

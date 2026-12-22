import type { Metadata } from 'next'
import { NotFoundClient } from './not-found-client'

/**
 * 全站 404 边界（服务端壳）：只负责 metadata 与渲染客户端件。
 * 标题经根 layout 的 title.template（'%s - ' + 站点名）拼站名，
 * 与 proxy 闸 lib/not-found-html.ts 的「页面未找到 · 58q8导航」
 * 同口径（分隔符随各自模板）；此前本文件是客户端组件、无 metadata
 * 导出，框架 404 页 title 回退为纯站名。
 * 客户端 hooks 逻辑（mounted/pathname 占位屏蔽）在 not-found-client.tsx。
 */
export const metadata: Metadata = { title: '页面未找到' }

export default function NotFound() {
  return <NotFoundClient />
}

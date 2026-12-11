import type { Metadata } from 'next'
import { MeSettingsViewLazy } from './me-settings-view-lazy'

/**
 * 用户中心「设置」。
 *
 * 页面本身是客户端岛（身份与偏好都在浏览器侧读取）；`/me/layout.tsx` 已为整棵
 * `/me/*` 声明 noindex，因此这里只补标题。
 */
export const metadata: Metadata = {
  title: '设置 · 用户中心',
  description: '默认搜索引擎、卡片密度、主题外观、0-RTT、快捷键、历史保留与遥测开关，及个性化画像与 AI 配置。',
}

// 设置页：渲染设置视图（懒加载）。
export default function MeSettingsPage() {
  return <MeSettingsViewLazy />
}

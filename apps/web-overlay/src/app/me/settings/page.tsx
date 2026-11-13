import type { Metadata } from 'next'
import { SettingsPreferencesViewLazy } from './settings-preferences-view-lazy'
import { ProfileBody } from '@/app/preferences/page'

/**
 * 用户中心「设置与偏好」（B 档合并页）。
 *
 * 页面本身是客户端岛（身份与偏好都在浏览器侧读取）；`/me/layout.tsx` 已为整棵
 * `/me/*` 声明 noindex，因此这里只补标题。/me/settings 默认「全局设置」Tab，
 * 画像内容由 preferences/page.tsx 的 ProfileBody 传入（单向 import，无循环）。
 */
export const metadata: Metadata = {
  title: '设置与偏好 · 用户中心',
  description: '默认搜索引擎、卡片密度、主题外观、0-RTT、快捷键、历史保留与遥测开关，以及个性化画像。',
}

export default function MeSettingsPage() {
  return <SettingsPreferencesViewLazy defaultTab="settings" profileContent={<ProfileBody />} />
}

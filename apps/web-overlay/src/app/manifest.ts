import type { MetadataRoute } from 'next'
import { readSiteSettings } from '@/lib/site-config-source'
import { normalizeBrandName, sanitizeBrandText } from '@/lib/brand'

/**
 * PWA manifest。
 *
 * 名称/描述/品牌色/图标跟随后台站点设置，图标未配置时使用内置默认。
 * `readSiteSettings` 读取最新配置，中枢不可达时返回归一化默认值。
 * 历史品牌名可能仍是上游 NavSphere，因此仍要过一遍品牌收敛。
 */
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const settings = await readSiteSettings()
  const brand = normalizeBrandName(settings.basic.title)
  return {
    name: brand,
    short_name: brand.length > 12 ? brand.slice(0, 12) : brand,
    description:
      sanitizeBrandText(settings.basic.description || '') || 'AI 原生的网址导航 —— 支持中文语义检索、拼音与关键词混合召回',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#ffffff',
    // 默认与 layout 浅色 meta theme-color / background_color 同为 #ffffff；
    // 后台配置 appearance.themeColor 时两处同源跟随（generateViewport）。
    theme_color: settings.appearance.themeColor ?? '#ffffff',
    lang: 'zh-CN',
    categories: ['navigation', 'productivity', 'utilities'],
    icons: [
      { src: settings.appearance.pwaIcon192 || '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: settings.appearance.pwaIcon512 || '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: settings.appearance.pwaMaskable512 || '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: '场景工作流', url: '/scenes' },
      { name: '热度榜', url: '/hot' },
      { name: '标签云', url: '/tags' },
      { name: '我的收藏', url: '/favorites' },
      // Batch 3 第 8 项 P2：断网时可从桌面快捷方式直达本机快照页。
      { name: '离线阅读', url: '/offline' },
      { name: '设为主页引导', url: '/offline#home-guide' },
    ],
  }
}

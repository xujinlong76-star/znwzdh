import { NextResponse } from 'next/server'
import type { SiteConfig } from '@/types/site'
import { readSiteSettings } from '@/lib/site-config-source'
// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。
// 本文件为 overlay 影子：上游底座同名文件带 runtime='edge'，与 cacheComponents 不兼容，
// 故由 overlay 以去段配置的副本接管。
//
// 深扫轮二修复：此前本路由返回硬编码 defaultConfig（TODO 未接真实配置），上游
// 客户端拿到的永远是 NavSphere 占位品牌，与后台 /admin/site 保存的设置脱节。
// 现改为读 readSiteSettings（与根布局/manifest 同源，'use cache' 60s + 标签失效），
// 投影为上游 SiteConfig 形状；字段为空时逐字段回退占位默认，保持上游契约的
// 非空预期；读取抛错时回退默认而非 500（品牌壳不因中枢抖动整页失败）。

const defaultConfig: SiteConfig = {
  basic: {
    title: 'NavSphere',
    description: 'A modern navigation platform',
    keywords: 'navigation, platform, web, management'
  },
  appearance: {
    logo: '/logo.png',
    favicon: '/favicon.ico',
    theme: 'system'
  },
  navigation: {
    linkTarget: '_blank'
  }
}

export async function GET() {
  try {
    const settings = await readSiteSettings()
    const config: SiteConfig = {
      basic: {
        title: settings.basic.title || defaultConfig.basic.title,
        description: settings.basic.description || defaultConfig.basic.description,
        keywords: settings.basic.keywords || defaultConfig.basic.keywords
      },
      appearance: {
        logo: settings.appearance.logo || defaultConfig.appearance.logo,
        favicon: settings.appearance.favicon || defaultConfig.appearance.favicon,
        theme: settings.appearance.theme
      },
      navigation: {
        linkTarget: settings.navigation.linkTarget
      }
    }
    return NextResponse.json(config)
  } catch (error) {
    console.error('Error fetching site config:', error)
    return NextResponse.json(defaultConfig)
  }
}

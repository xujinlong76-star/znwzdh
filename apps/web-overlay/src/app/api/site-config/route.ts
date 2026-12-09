import { NextResponse } from 'next/server'
import type { SiteConfig } from '@/types/site'
// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。
// 本文件为 overlay 影子：上游底座同名文件带 runtime='edge'，与 cacheComponents 不兼容，
// 故由 overlay 以去段配置的副本接管（内容与上游 6ba74fab 一致，仅删该行）。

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
    // TODO: 从数据库或文件系统获取配置
    // 现在先返回默认配置
    return NextResponse.json(defaultConfig)
  } catch (error) {
    console.error('Error fetching site config:', error)
    return NextResponse.json(defaultConfig)
  }
}

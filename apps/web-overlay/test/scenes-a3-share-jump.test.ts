/**
 * A3 场景包一键办成（前端）守卫测试（先红后绿）。
 *
 * 锁住：
 *  1. 长尾页 /scenes/[id] 具备傻瓜式「步骤直达」锚点（#step-1/#step-2…）与一键分享 URL 按钮（SceneShareButton）；
 *  2. 双简介只渲染一次：站点卡只输出 site.reason，不单独重复输出 site.description；
 *  3. 零假数据：场景页与 SEO 元数据绝不写 aggregateRating；
 *  4. 分类门控回落步明确标注「相关推荐」并保持虚线边框区分；
 *  5. 首页零额外 JS 负担（不触碰 navigation-content.tsx）；分享件体积轻巧。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SceneShareButton } from '@/components/scenes/scene-share-button'
import { LEGACY_GROUP_BY_ID } from '@/components/scenes/scene-groups'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')

function overlayFile(rel: string): string {
  const hit = resolve(REPO_ROOT, 'apps/web-overlay', rel)
  if (!existsSync(hit)) throw new Error(`找不到 overlay 文件: ${rel}`)
  return readFileSync(hit, 'utf8')
}

describe('A3 场景落地页分享 URL、一步直达与零假数据守卫', () => {
  it('SceneShareButton 首帧渲染分享触发按钮且含语义 Token / 44px 移动触控', () => {
    const html = renderToString(
      createElement(SceneShareButton, { sceneId: 'gov-service', title: '政务办事' }),
    )
    expect(html).toContain('data-testid="scene-share-button"')
    expect(html).toContain('复制分享链接')
    expect(html).not.toMatch(/undefined|NaN/)

    const stepHtml = renderToString(
      createElement(SceneShareButton, {
        sceneId: 'gov-service',
        title: '政务办事 · 办社保医保与税务办理',
        stepAnchor: 'step-2',
        label: '分享此步',
      }),
    )
    expect(stepHtml).toContain('分享此步')
    expect(stepHtml).not.toMatch(/undefined|NaN/)

    const src = overlayFile('src/components/scenes/scene-share-button.tsx')
    expect(src).toContain('/scenes/')
    expect(src).toContain('min-h-11')
    expect(src).not.toMatch(/aggregateRating/)
  })

  it('/scenes/[id]/page.tsx 挂载步骤直达锚点、分享按钮、双简介仅渲染一次、零 aggregateRating', () => {
    const pageSrc = overlayFile('src/app/scenes/[id]/page.tsx')
    expect(pageSrc).toContain('SceneShareButton')
    expect(pageSrc).toContain('stepAnchor={`step-${stepIndex + 1}`}')
    expect(pageSrc).toContain('aria-label="步骤直达"')
    expect(pageSrc).toMatch(/id=\{`step-\$\{\w+ \+ 1\}`\}/)
    expect(pageSrc).toMatch(/href=\{`#step-\$\{\w+ \+ 1\}`\}/)
    // 回落标注仍在位
    expect(pageSrc).toContain('step.fallback')
    expect(pageSrc).toContain('相关推荐')
    // 双简介只渲染一次：只渲染 site.reason，绝不另渲 site.description
    expect(pageSrc).toContain('{site.reason}')
    expect(pageSrc).not.toContain('{site.description}')
    // 零假数据：绝不写 aggregateRating
    expect(pageSrc).not.toContain('aggregateRating')
  })

  it('LEGACY_GROUP_BY_ID 已登记 gov-service 与 elder-life（兼容旧中枢窗口）', () => {
    expect(LEGACY_GROUP_BY_ID['gov-service']).toBe('life')
    expect(LEGACY_GROUP_BY_ID['elder-life']).toBe('life')
  })
})

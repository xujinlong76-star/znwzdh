import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { resolveLogoTile, resolveSiteIcon } from '../src/components/site-favicon'

const REPO = fileURLToPath(new URL('../../..', import.meta.url))
const OVERLAY_PUBLIC = resolve(REPO, 'apps/web-overlay/public')
const WEB_PUBLIC = resolve(REPO, 'apps/web/public')
const BASELINE_PATH = resolve(REPO, 'scripts/icon-coverage-baseline.json')

const NEW_UNIQUE_ICONS: readonly string[] = [
  '/brand-icons/360-cn-official.ico',
  '/brand-icons/tencent-group.png',
  '/brand-icons/bytedance-group.png',
  '/brand-icons/alibabagroup-com.jpg',
  '/brand-icons/notebook-google-com.svg',
  '/brand-icons/ele-me.png',
  '/brand-icons/short-io.png',
  '/brand-icons/javascript-info.png',
  '/brand-icons/10010-com.ico',
  '/brand-icons/189-cn.ico',
  '/brand-icons/lingma-aliyun.png',
  '/brand-icons/gh-langchain-ai.png',
  '/brand-icons/gh-cline.png',
  '/brand-icons/gh-qwenlm.jpg',
  '/brand-icons/gh-vllm-project.png',
  '/brand-icons/gh-sissbruecker.png',
  '/brand-icons/gh-ohmyzsh.png',
  '/brand-icons/gh-bash-it.png',
  '/brand-icons/gh-nicknisi.png',
]

function validMagic(buf: Buffer, path: string): boolean {
  if (buf.length < 24) return false
  if (path.endsWith('.png')) return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
  if (path.endsWith('.jpg')) return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
  if (path.endsWith('.ico')) return buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00
  if (path.endsWith('.svg')) {
    const s = buf.toString('utf8')
    return /<svg[\s>]/i.test(s) && /<\/svg>/i.test(s) && !/<!doctype\s+html/i.test(s)
  }
  return false
}

describe('阶段1 图标远程代理依赖清零守卫（499→4）', () => {
  it('基线棘轮收紧：maxRemote<=4, maxMissing<=9, maxMissingDefault<=9, maxDuplicateFiles<=1374', () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
    expect(baseline.maxRemote).toBeLessThanOrEqual(4)
    expect(baseline.maxMissing).toBeLessThanOrEqual(9)
    expect(baseline.maxMissingDefault).toBeLessThanOrEqual(9)
    expect(baseline.duplicateIcons?.maxDuplicateFiles).toBeLessThanOrEqual(1374)
  })

  it('19 个新增真标双树落盘、魔数合法且互不撞 SHA', () => {
    const shas = new Set<string>()
    for (const rel of NEW_UNIQUE_ICONS) {
      const ov = resolve(OVERLAY_PUBLIC, `.${rel}`)
      const wb = resolve(WEB_PUBLIC, `.${rel}`)
      expect(existsSync(ov), `${rel} overlay 存在`).toBe(true)
      expect(existsSync(wb), `${rel} web 镜像存在`).toBe(true)
      const buf = readFileSync(ov)
      expect(validMagic(buf, rel), `${rel} 文件魔数合法`).toBe(true)
      expect(buf.equals(readFileSync(wb)), `${rel} 双树逐字节一致`).toBe(true)
      const sha = createHash('sha256').update(buf).digest('hex')
      expect(shas.has(sha), `${rel} 不得与本批其他文件撞 SHA`).toBe(false)
      shas.add(sha)
    }
  })

  it('通义灵码走本地图标不再外链 alicdn；Windsurf 配固定浅色底块防暗底隐身', () => {
    expect(resolveSiteIcon('https://tongyi.aliyun.com/lingma', '通义灵码')).toBe('/brand-icons/lingma-aliyun.png')
    expect(resolveLogoTile('https://www.windsurf.com')).toBe('light')
  })

  it('诚实保留的 4 条远程引用均不可静默伪造本地文件', () => {
    const nav = readFileSync(resolve(REPO, 'apps/web-overlay/src/navsphere/content/navigation.json'), 'utf8')
    const seed = readFileSync(resolve(REPO, 'apps/api/src/seed-data.json'), 'utf8')
    const navDef = JSON.parse(readFileSync(resolve(REPO, 'apps/web-overlay/src/navsphere/content/navigation-default.json'), 'utf8'))
    const remotesDef: string[] = []
    const walk = (items: Array<{ href?: string; icon?: string; enabled?: boolean; items?: unknown[]; subCategories?: unknown[] }>) => {
      for (const it of items ?? []) {
        if (it?.href && it.enabled !== false && typeof it.icon === 'string' && /^https?:\/\//i.test(it.icon)) {
          remotesDef.push(it.href)
        }
        walk(it?.items as typeof items)
        walk(it?.subCategories as typeof items)
      }
    }
    walk(navDef.navigationItems)
    expect(remotesDef).toEqual([])
    expect(nav).toContain('https://character.ai/favicon.ico')
    expect(nav).toContain('https://www.10086.cn/favicon.ico')
    expect(nav).toContain('https://www.antgroup.com/favicon.ico')
    expect(seed).toContain('https://www.guahao.com/favicon.ico')
  })
})

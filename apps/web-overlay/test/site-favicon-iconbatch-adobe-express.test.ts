import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolveSiteIcon } from '../src/lib/server/brand-icon-registry'

/**
 * 图标：Adobe Express（2026-11-30 进化轮 01:22，新增背景移除条目）。
 *
 * 新增条目：navigation.json AI 工具 > AI 图像编辑，Adobe Express，
 * href https://www.adobe.com/express/spotlight/feature/image/remove-background，
 * 免费在线一键去背景、导出透明 PNG（remove.bg 2026-12-01 下线后的免费平替，
 * 与改由 Pixlr 承接的 Remove.bg、Photopea 同为「抠图」入口）。
 *
 * 规则：www.adobe.com 与 Firefly / Illustrator 共享 adobe.com，hostname map
 * 无法区分（map 里无 adobe.com 键），仿 Firefly 先例走 map 前标题规则。
 * 必须用 'adobe express' 全词——裸 'express' 会误伤 Express.js
 * （navigation.json 另有 Express 一站，expressjs.com，走
 * 'expressjs.com=expresss' 键）；全库核对标题含 'adobe express' 仅此一站。
 *
 * 图标来源：App Store CDN 1024×1024 原图（Adobe Express 应用图标，
 * https://apps.apple.com/us/app/adobe-express-create-anything/id1051937863，
 * mzstatic Purple211 AppIcon，品红 Xd 字标 + 深紫底），LANCZOS 缩至
 * 128×128 落盘 adobe-express.png（5,307 B）。Adobe 官方产品图标 SVG
 * （adobe.com/cc-shared/assets/img/product-icons/svg/express-64.svg）
 * 直连 curl 回 403（Akamai WAF），未采用；Simple Icons 无 Adobe Express
 * 标。navigation.json 的 icon 字段为 https://www.adobe.com/favicon.ico，
 * 被 isRemoteRawFavicon 拦截后回落标题规则。
 *
 * 深色事实钉死（只记、不加底块、不改组件）：深紫底 RGB 不透明图，深色
 * 主题下与背景对比弱属已知局限（同 Adobe Color / devin.svg 等黑标类别），
 * 留待深色底块统一处理轮。
 */

const CASES: Array<{ url: string; title: string; customIcon?: string; expected: string }> = [
  // Adobe Express：customIcon 为 Adobe 通用 favicon.ico，被拦截后走标题规则
  { url: 'https://www.adobe.com/express/spotlight/feature/image/remove-background', title: 'Adobe Express', customIcon: 'https://www.adobe.com/favicon.ico', expected: '/brand-icons/adobe-express.png' },
  // 回归：Express.js 不得被 'adobe express' 规则误伤，仍走 expressjs.com 键
  { url: 'https://expressjs.com/', title: 'Express', customIcon: 'https://expressjs.com/favicon.ico', expected: '/brand-icons/express.svg' },
]

describe('resolveSiteIcon（Adobe Express，2026-11-30 进化轮 01:22）', () => {
  it.each(CASES)(' $title 解析到 $expected', ({ url, title, customIcon, expected }) => {
    expect(resolveSiteIcon(url, title, customIcon)).toBe(expected)
  })

  it('本地品牌资产在 served 树的 public/brand-icons/ 落盘', () => {
    const dir = fileURLToPath(new URL('../public/brand-icons/', import.meta.url))
    expect(existsSync(`${dir}adobe-express.png`), 'adobe-express.png').toBe(true)
  })

  it('光栅落盘尺寸钉死：128×128 PNG', () => {
    const dir = fileURLToPath(new URL('../public/brand-icons/', import.meta.url))
    const buf = readFileSync(`${dir}adobe-express.png`)
    expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true)
    expect({ width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }).toEqual({ width: 128, height: 128 })
  })

  it('单站落盘 ≤ ~15KB', () => {
    const dir = fileURLToPath(new URL('../public/brand-icons/', import.meta.url))
    expect(statSync(`${dir}adobe-express.png`).size).toBeLessThanOrEqual(15 * 1024)
  })

  it('深色事实钉死：RGB 不透明深紫底（IHDR 色彩类型 2），留待深色底块统一处理轮', () => {
    const dir = fileURLToPath(new URL('../public/brand-icons/', import.meta.url))
    const buf = readFileSync(`${dir}adobe-express.png`)
    // IHDR：色彩类型在 offset 25；2 = RGB（不透明），非 RGBA 透明底
    expect(buf[25]).toBe(2)
  })
})

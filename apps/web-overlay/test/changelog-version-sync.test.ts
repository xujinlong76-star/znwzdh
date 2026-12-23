/**
 * 版本号单一事实源守卫（SPEC-更新日志-2026-12-14 §3.6 第 3 点）。
 *
 * 背景：代码注释长期声称有「plugin-round2-batch-d 测试断言与 package.json 相等」，
 * 但实测 `git grep -l NAVHUB_APP_VERSION -- "*.test.ts"` 为空——
 * plugin-manifest-parity.test.ts 只守三份副本彼此一致，不守与根 package.json 一致。
 * 结果：改 package.json 升版本却漏改 NAVHUB_APP_VERSION（或反向），三副本仍互相一致、
 * 守卫全绿，页面/插件展示的版本却已经和发布版本漂开。本文件补上这一层。
 *
 * 唯一事实源：仓库根 package.json 的 version。
 * 受检副本（§3.6 决策 2）：packages/core/src/plugin-manifest.ts（源）、
 * apps/web-overlay/src/lib/plugins/plugin-manifest.ts（mirror 生成）、
 * apps/web/src/lib/plugins/plugin-manifest.ts（再镜像）。
 *
 * 断言占语义结构而非写死 "0.1.0"：版本串从 package.json 实时读出再比对，
 * 升版本时本测试不需要改一行。解析失败（锚点不存在）立刻抛错，不静默空串。
 *
 * 变异自检钩子：NAVHUB_GUARD_ROOT 可把读取根指到临时副本目录（含 package.json +
 * 镜像结构），用于「改坏副本必须变红」的证明；生产/CI 不设该变量，永远读真实仓库。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = new URL('../../../', import.meta.url)
const ROOT = process.env.NAVHUB_GUARD_ROOT ? new URL(`file:///${process.env.NAVHUB_GUARD_ROOT.replace(/\\/g, '/')}/`) : REPO_ROOT
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, ROOT)), 'utf8')

/** 三处 NAVHUB_APP_VERSION 受检副本（paths 相对于读取根） */
const VERSION_COPIES = [
  'packages/core/src/plugin-manifest.ts',
  'apps/web-overlay/src/lib/plugins/plugin-manifest.ts',
  'apps/web/src/lib/plugins/plugin-manifest.ts',
] as const

/** 从 package.json 取 version（要求非空字符串） */
function readPackageVersion(): string {
  const parsed = JSON.parse(read('package.json')) as { version?: unknown }
  const version = parsed.version
  if (typeof version !== 'string' || version.trim().length === 0) {
    throw new Error('package.json 缺少非空 version 字段')
  }
  return version.trim()
}

/**
 * 从源码里取 NAVHUB_APP_VERSION 的字面量值。
 * 锚点不命中就抛错——防止 indexOf 返回 -1 后切出静默空串让断言假通过。
 */
function readAppVersion(source: string, file: string): string {
  const anchor = 'NAVHUB_APP_VERSION'
  const decl = source.indexOf(`export const ${anchor}`)
  if (decl < 0) throw new Error(`${file} 未找到 "export const ${anchor}" 声明`)
  const eq = source.indexOf('=', decl)
  if (eq < 0) throw new Error(`${file} 的 ${anchor} 声明缺少 =`)
  const semi = source.indexOf('\n', eq)
  if (semi < 0) throw new Error(`${file} 的 ${anchor} 声明缺少换行结尾`)
  const segment = source.slice(eq + 1, semi)
  const matched = segment.match(/["']([^"']+)["']/)
  if (!matched) throw new Error(`${file} 的 ${anchor} 不是字符串字面量：${segment.trim()}`)
  return matched[1]
}

describe('NAVHUB_APP_VERSION 与根 package.json version 一致（§3.6 漂移守卫）', () => {
  const pkgVersion = readPackageVersion()

  it('package.json 版本是合法 SemVer（MAJOR.MINOR.PATCH，无预发布/构建元数据）', () => {
    expect(pkgVersion).toMatch(/^\d+\.\d+\.\d+$/)
  })

  for (const file of VERSION_COPIES) {
    it(`${file} 的 NAVHUB_APP_VERSION === package.json version`, () => {
      expect(readAppVersion(read(file), file)).toBe(pkgVersion)
    })
  }

  it('三处副本彼此完全一致（core 为源，overlay/web 是镜像）', () => {
    const values = VERSION_COPIES.map((file) => readAppVersion(read(file), file))
    expect(new Set(values).size).toBe(1)
  })
})

/**
 * DIY 金库跨设备文案守卫（5404 ISSUE-1）。
 *
 * 真实缺口：金库按 identity 分槽（登录 userId / 未登录本机 anonId，见
 * lib/identity.ts getIdentity），未登录推送后换设备必然是另一个 anonId，
 * 同主密码也查无备份；旧弹窗文案却只说「新设备输入相同主密码即可一键
 * 拉取还原」，全弹窗无登录前提提示。
 *
 * 先红证据：本文件在修复前 main 上必红——VAULT_CROSS_DEVICE_HINT /
 * VAULT_ANON_WARNING 不存在（导入为 undefined，断言失败），且弹窗源码
 * 含旧误导句、无 isLoggedIn 接线。修复后全绿。
 * 镜像到 apps/web/test 后由根 vitest 执行：
 *   pnpm mirror:web && pnpm exec vitest run apps/web/test/vault-cross-device-copy-guard.test.ts
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  VAULT_ANON_WARNING,
  VAULT_CROSS_DEVICE_HINT,
  cloudPullFailureNotice,
} from '../src/lib/modular/vault-copy'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return hit
}

const dialog = readFileSync(overlayFile('src/components/home-diy-backup-dialog.tsx'), 'utf8')

describe('跨设备提示必须带登录前提且不承诺自动同步', () => {
  it('提示明示登录同一账号 + 手动拉取', () => {
    expect(VAULT_CROSS_DEVICE_HINT).toContain('登录同一账号')
    expect(VAULT_CROSS_DEVICE_HINT).toContain('手动拉取')
  })

  it('提示明示不会自动同步，绝不承诺自动同步', () => {
    expect(VAULT_CROSS_DEVICE_HINT).toContain('不会自动同步')
    expect(VAULT_CROSS_DEVICE_HINT).not.toMatch(/(?<!不)会自动同步|自动同步至|实时同步/)
  })

  it('未登录警示说清换设备查不到 + 先登录再同步 + 本机备份兜底', () => {
    expect(VAULT_ANON_WARNING).toContain('当前未登录')
    expect(VAULT_ANON_WARNING).toContain('换设备')
    expect(VAULT_ANON_WARNING).toContain('查不到')
    expect(VAULT_ANON_WARNING).toContain('先登录同一账号再同步')
    expect(VAULT_ANON_WARNING).toContain('.enc.json')
  })

  it('no_vault 失败文案给出登录同一账号的纠正动作', () => {
    const notice = cloudPullFailureNotice('no_vault')
    expect(notice.description).toContain('登录与同步时同一账号')
    expect(notice.description).toContain('回原设备登录后重新同步')
  })
})

describe('弹窗接线', () => {
  it('旧误导句已移除', () => {
    expect(dialog).not.toContain('新设备输入相同主密码即可一键拉取还原')
  })

  it('弹窗用 isLoggedIn 判定并仅未登录时渲染警示（不禁用同步）', () => {
    expect(dialog).toContain("from '@/lib/identity'")
    expect(dialog).toContain('isLoggedIn()')
    expect(dialog).toContain('vaultLoggedIn === false')
    expect(dialog).toContain('VAULT_ANON_WARNING')
    expect(dialog).toContain('VAULT_CROSS_DEVICE_HINT')
  })
})

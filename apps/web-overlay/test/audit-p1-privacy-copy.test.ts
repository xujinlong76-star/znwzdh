import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { maskAnonId } from '@/lib/identity'

/**
 * P1-⑧（G6 隐私与安全文案）守卫。
 *
 * 钉住四项：
 * ① 界面不再出现「零知识」「零外泄」这类无法证实的绝对词，改成可验证的说法，
 *    含保证意味的加密说明补「未经第三方安全审计」；
 * ② 「自动记录搜索历史」开关的说明不再谎称关掉就停写云端——匿名使用时服务端
 *    仍会记录（apps/api/src/routes/search.ts 的 recordSearch 门控只读服务端
 *    设置，匿名设置只存本机），只改文案，不动默认值与开关行为；
 * ③ 匿名标识默认掩码展示，主动操作才显示完整标识并提示风险；
 * ④ 邮件通知通道未接通：开关禁用并注明「即将上线」。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

const SAMPLE_ANON_ID = 'anon-12345678-1234-4abc-9def-1234567890ab'

describe('maskAnonId 匿名标识掩码', () => {
  it('只露头尾，中间打码', () => {
    expect(maskAnonId(SAMPLE_ANON_ID)).toBe('anon-12345••••••••90ab')
  })

  it('掩码后拼不出中间段', () => {
    expect(maskAnonId(SAMPLE_ANON_ID)).not.toContain('1234-4abc')
    expect(maskAnonId(SAMPLE_ANON_ID)).not.toContain('1234567890')
  })

  it('短标识只露前 4 位', () => {
    expect(maskAnonId('anon-abc')).toBe('anon••••')
  })

  it('空串返回空串', () => {
    expect(maskAnonId('')).toBe('')
  })
})

describe('P1-⑧ 隐私文案：不再出现无法证实的绝对词', () => {
  it('收藏页：加密金库说明改成可验证的说法', () => {
    const src = read('src/app/favorites/page.tsx')
    expect(src).toContain('我的离线收藏与加密金库')
    expect(src).toContain('密码不出本机、忘记无法找回（未经第三方安全审计）')
    expect(src).not.toContain('我的离线收藏与零知识金库')
    expect(src).not.toContain('密码不上云、不可逆、防篡改')
    expect(src).not.toContain('零知识：密码不上云')
  })

  it('金库导出面板与数据页：删「零知识」', () => {
    const panels = read('src/components/user-center/favorites-vault-panels.tsx')
    expect(panels).toContain('导出加密金库 (.navhub.vault)')
    expect(panels).toContain('未经第三方安全审计')
    expect(panels).not.toContain('零知识')
    const data = read('src/app/me/data/page.tsx')
    expect(data).toContain('仅清除 E2EE 金库密文')
    expect(data).not.toContain('仅清除零知识 E2EE 金库密文')
  })

  it('金库管理页：说明改名并补未经审计提示', () => {
    const src = read('src/app/me/vault/page.tsx')
    expect(src).toContain('加密方式说明')
    expect(src).toContain('未经第三方安全审计')
    expect(src).not.toContain('零知识')
  })

  it('DIY 备份弹窗与导入页：删「零知识」「零外泄」', () => {
    const dialog = read('src/components/home-diy-backup-dialog.tsx')
    expect(dialog).toContain('E2EE 金库加密')
    expect(dialog).not.toContain('零知识 E2EE 金库加密')
    expect(dialog).not.toContain('零知识安全密文')
    expect(dialog).not.toContain('服务端零知识')
    const importer = read('src/components/bookmark-importer.tsx')
    expect(importer).toContain('解析全程在本地')
    expect(importer).not.toContain('零外泄')
  })

  it('算法实验室：金库演示删「零知识」「不可逆密文」', () => {
    const panel = read('src/components/algorithm-lab/vault-panel.tsx')
    expect(panel).toContain('本地优先 E2EE 端到端加密金库')
    expect(panel).not.toContain('零知识 E2EE 端到端加密金库')
    expect(panel).not.toContain('不可逆密文')
    expect(panel).not.toContain('零知识加密')
    const lab = read('src/components/algorithm-lab.tsx')
    expect(lab).toContain('AES-256-GCM 端到端私密金库')
    expect(lab).not.toContain('AES-256-GCM 零知识端到端私密金库')
  })

  it('小部件与提示文案：删「零知识」', () => {
    expect(read('src/components/modular/modules/metrics-widget.tsx')).toContain('E2EE 加密金库')
    const dock = read('src/components/modular/modules/favorites-dock-widget.tsx')
    // Wave C9：收藏云端同步走明文 ops（hooks/useFavorites 的 syncFavoritesToCloud
    // 只推 siteId/note/tags，不加密）；E2EE 只覆盖手动金库文件导出与首页布局密文
    // 备份。工作台不得宣称同步已 E2EE——与收藏页「本地离线优先，登录后自动与云端
    // 同步」同一口径。
    expect(dock).toContain('本地优先，登录后同步云端')
    expect(dock).not.toContain('已集成 E2EE 本地同步')
    // 同一模块在模块注册表里的角标也不得挂 E2EE：改前为 'E2EE 同步'。
    const registry = read('src/lib/modular/registry.ts')
    const dockEntry = registry.slice(registry.indexOf("'favorites-dock'"))
    expect(dockEntry.slice(0, 800)).toContain("badge: '本地优先'")
    expect(registry).not.toContain("badge: 'E2EE 同步'")
    expect(dock).not.toContain('零知识')
    const vaultLib = read('src/lib/favorites-vault.ts')
    expect(vaultLib).toContain('加密金库解密成功')
    expect(vaultLib).not.toContain('零知识')
    const io = read('src/lib/modular/home-diy-io.ts')
    expect(io).toContain('加密金库解密成功')
    expect(io).not.toContain('零知识金库')
  })
})

describe('P1-⑧ 搜索历史开关说明：不谎称关掉就停写', () => {
  it('设置面板的说明如实区分登录与匿名', () => {
    const src = read('src/components/user-center/settings-panel.tsx')
    expect(src).toContain('登录账号关闭后不再写入云端；匿名使用仍会记录，可在「数据与安全」清除')
    expect(src).not.toContain('关闭后搜索请求不再写入云端搜索历史表')
  })

  it('入口徽章不再对匿名用户谎称已暂停', () => {
    const src = read('src/components/user-center/dashboard/entry-groups.tsx')
    expect(src).toContain('匿名仍会记录')
  })
})

describe('P1-⑧ 匿名标识：默认掩码，主动操作才显示全文', () => {
  it('账号卡默认渲染掩码，完整标识只在主动展开时出现', () => {
    const src = read('src/components/user-center/dashboard/account-card.tsx')
    expect(src).toContain('showFullId ? anonId : maskAnonId(anonId)')
    expect(src).toContain('显示完整标识')
    expect(src).toContain('请勿分享完整标识')
    expect(src).not.toContain('完整标识：</span>')
  })
})

describe('P1-⑧ 邮件通知：通道未接通时开关禁用', () => {
  it('开关接未接通信号并注明即将上线', () => {
    const src = read('src/app/me/notifications/page.tsx')
    expect(src).toContain('EMAIL_CHANNEL_CONNECTED = false')
    expect(src).toContain('邮件通知即将上线')
    expect(src).toContain('即将上线')
    expect(src).toContain('disabled={settingsBusy || !settingsLoaded || !EMAIL_CHANNEL_CONNECTED}')
  })

  it('A7：通道未接通时邮件开关视觉上也不得呈开启态', () => {
    const src = read('src/app/me/notifications/page.tsx')
    // 默认 emailNotificationsEnabled=true；此前开关按储存值渲染 bg-primary + 钮右移，
    // 禁用态看着像已开启。视觉开启只允许在通道接通且设置开启时成立。
    expect(src).toContain('EMAIL_CHANNEL_CONNECTED && settings.emailNotificationsEnabled')
    expect(src).toContain('aria-checked={emailSwitchOn}')
  })
})

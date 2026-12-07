/**
 * toast / Dialog 无障碍共享封装（批 F B12）。
 *
 * 共享封装（components/ui/accessible-dialog.tsx）：
 *  - AccessibleDialogContent：title 必填（类型层强制，读屏必有
 *    aria-labelledby）；打开聚焦首个可聚焦元素/指定选择器；关闭归还焦点到
 *    打开前聚焦的元素（程序化打开也归还）；Esc 与焦点陷阱沿用 Radix 模态
 *    默认；关闭按钮中文 aria-label。
 *  - AccessibleConfirmDialog：替代 window.confirm 的 destructive 确认壳，
 *    默认聚焦取消按钮，Esc/遮罩关闭一律视为取消。
 *  - Toast 通道（§1.2 统一到 Sonner 后改写）：use-toast 适配层把
 *    destructive 转 Sonner error 通道并写入 assertive 播报区立即播报，
 *    其余走 Sonner 默认 polite 区域；SonnerToaster 挂 closeButton
 *    （键盘可关）。原 Radix Toast 根节点 role/aria 断言随 Radix toast
 *    退役改指新通道，语义不变（destructive 立即播报、其余礼貌播报）。
 *
 * 本仓库无 jsdom / @testing-library/react（见 skin-picker.test.ts 头注），
 * 组件挂载行为用源码守卫钉死，真实焦点行为走开发栈 + axe 实测（见回报）。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

const wrapper = overlaySource('src/components/ui/accessible-dialog.tsx')

describe('AccessibleDialogContent：统一封装', () => {
  it('title 必填（类型层强制）：无标题对话框写不出来', () => {
    expect(wrapper).toContain('title: React.ReactNode')
    expect(wrapper).toContain('DialogTitle')
    expect(wrapper).toContain('DialogDescription')
  })

  it('打开聚焦：首个可聚焦元素 / 指定选择器 / 关闭按钮三路齐全', () => {
    expect(wrapper).toContain('FOCUSABLE_SELECTOR')
    expect(wrapper).toContain('initialFocusSelector')
    expect(wrapper).toContain('[data-accessible-dialog-close]')
    expect(wrapper).toContain('onOpenAutoFocus')
  })

  it('关闭归还焦点：记打开前焦点，归还时校验仍在文档内且未禁用', () => {
    expect(wrapper).toContain('triggerRef')
    expect(wrapper).toContain('document.activeElement')
    expect(wrapper).toContain('document.contains(target)')
    expect(wrapper).toContain("hasAttribute('disabled')")
    expect(wrapper).toContain('onCloseAutoFocus')
    expect(wrapper).toContain('target.focus()')
  })

  it('Esc 与焦点陷阱沿用 Radix 模态默认，不另造（只包一层，不改语义）', () => {
    expect(wrapper).toContain('DialogPrimitive.Content')
    expect(wrapper).toContain('@radix-ui/react-dialog')
  })

  it('关闭按钮中文无障碍名，不用英文 sr-only "Close"', () => {
    expect(wrapper).toContain('aria-label="关闭对话框"')
    expect(wrapper).not.toContain('sr-only">Close<')
  })
})

describe('AccessibleConfirmDialog：替代 window.confirm', () => {
  it('默认聚焦取消按钮（安全动作），destructive 确认不许默认聚焦确认', () => {
    expect(wrapper).toContain("initialFocus = 'cancel'")
    expect(wrapper).toContain('[data-confirm-cancel]')
    expect(wrapper).toContain('[data-confirm-ok]')
    expect(wrapper).toContain("initialFocus === 'confirm' && !destructive")
  })

  it('确认按钮 destructive 时用危险样式；取消只关弹窗不调 onConfirm', () => {
    expect(wrapper).toContain("variant={destructive ? 'destructive' : 'default'}")
    expect(wrapper).toContain('onClick={() => onOpenChange(false)}')
  })
})

describe('B12 迁移：插件市场侧 Dialog 走共享封装', () => {
  const migrated = [
    'src/components/plugins/plugin-install-modal.tsx',
    'src/components/plugins/plugin-report-modal.tsx',
    'src/components/plugins/export-plugin-modal.tsx',
    'src/components/plugins/plugin-audit-modal.tsx',
    'src/components/plugins/plugin-taps-modal.tsx',
    'src/components/plugins/ai-plugin-studio-modal.tsx',
    'src/app/marketplace/[slug]/detail-modals.tsx',
    'src/app/admin/plugins/page.tsx',
  ]

  it.each(migrated)('%s 用 AccessibleDialogContent，不再直写 DialogContent', (rel) => {
    const src = overlaySource(rel)
    expect(src).toContain('AccessibleDialogContent')
    expect(src).not.toContain('<DialogContent')
    // R7 改写（2026-11-30）：旧断言 `not.toContain('DialogContent,')` /
    // `not.toContain('DialogContent }')` 会把新引入本身
    // `import { AccessibleDialogContent }` 当成命中——'AccessibleDialogContent }'
    // 含 'DialogContent }' 子串，6 个已迁移弹窗因此假红。改用词界正则，
    // 只拦独立的 DialogContent 标识符，不拦 AccessibleDialogContent。
    expect(src).not.toMatch(/\bDialogContent[,}]/)
  })

  it('detail-modals 不再用 registry 的 dialog（两套 Dialog 收敛到 ui 封装）', () => {
    const src = overlaySource('src/app/marketplace/[slug]/detail-modals.tsx')
    expect(src).not.toContain("@/registry/new-york/ui/dialog")
  })

  it('ui/dialog.tsx 与 registry dialog 原样不动（未迁移调用方保持原行为）', () => {
    expect(overlaySource('src/components/ui/dialog.tsx')).toContain(
      '<span className="sr-only">Close</span>',
    )
  })
})

describe('B12 迁移：destructive 确认不用 window.confirm', () => {
  it('已安装管家卸载确认走 AccessibleConfirmDialog', () => {
    const src = overlaySource('src/app/marketplace/installed/page.tsx')
    expect(src).toContain('AccessibleConfirmDialog')
    expect(src).not.toContain('window.confirm(')
  })

  it('版本时间轴回滚确认走 AccessibleConfirmDialog', () => {
    const src = overlaySource('src/components/plugins/plugin-version-timeline.tsx')
    expect(src).toContain('AccessibleConfirmDialog')
    expect(src).not.toContain('window.confirm(')
  })

  it('管理台 confirm 不动：批 D-9 守卫钉死了 handleApprove 的 confirm 原文形', () => {
    const src = overlaySource('src/app/admin/plugins/page.tsx')
    expect(src).toContain('if (!opts?.skipConfirm && !confirm(')
  })
})

describe('B12 Toast 通道：role/aria 与键盘可关', () => {
  // §1.2 改写原因：Radix toast 已退役、通知统一到 Sonner；原断言钉的是
  // Radix 根节点的 role/aria-live 条件式，新通道的等价语义是「适配层
  // destructive→error + assertive 播报区、其余 polite」。断言改指新实现，
  // 守卫意图（destructive 立即播报）不变。
  it('适配层：destructive 走 error 通道并写 assertive 播报区', () => {
    const adapter = overlaySource('src/components/ui/use-toast.ts')
    expect(adapter).toContain('sonnerToast.error')
    expect(adapter).toContain('announceAssertive')
    expect(adapter).toContain('navhub-toast-assertive')
    const providers = overlaySource('src/components/providers.tsx')
    expect(providers).toContain('id="navhub-toast-assertive"')
    expect(providers).toContain('aria-live="assertive"')
  })

  it('Sonner 通道挂 closeButton（键盘可关 toast）', () => {
    // 2026-12-07 断言改写原因：原断言读 src/app/providers.tsx，而该文件
    // 全仓零引用（layout.tsx 引的是 @/components/providers），守卫在断言
    // 死文件——真实挂载点缺 closeButton 时照样绿（假绿）。改指真实挂载
    // 文件后，删掉 closeButton 必须让本断言变红（已证伪，见修复回报）。
    const providers = overlaySource('src/components/providers.tsx')
    expect(providers).toContain('<SonnerToaster richColors position="top-center" closeButton />')
  })

  it('全局播报与预取挂在真实 providers，孤儿 app/providers.tsx 不得复活', () => {
    // 同上假绿根源：LayoutSyncAnnouncer / PredictivePrefetchProvider 曾
    // 只挂死文件，生产从未生效。钉死真实挂载点 + 孤儿文件不存在，
    // 防同类「挂了但没人引」回归。
    const providers = overlaySource('src/components/providers.tsx')
    // 断言 JSX 挂载形态而非裸标识符：只删挂载行、保留 import 定义时
    // 裸子串断言仍绿（2026-12-07 变异实测），等于没钉住挂载点。
    expect(providers).toContain('<LayoutSyncAnnouncer />')
    expect(providers).toContain('<PredictivePrefetchProvider>{null}</PredictivePrefetchProvider>')
    const orphan = resolve(HERE, '..', 'src/app/providers.tsx')
    const orphanFromMirror = resolve(HERE, '..', '..', 'web-overlay', 'src/app/providers.tsx')
    expect(existsSync(orphan) || existsSync(orphanFromMirror)).toBe(false)
  })
})

/**
 * 插件市场撤销接入 UndoBar（批 F B5，协调者裁决形态）。
 *
 * 形态：不另建 toast 撤销体系。全局撤销条 UndoBar 已实现且刻意不用 toast，
 * 本线只把插件市场 destructive 操作接入 pushGlobalUndo（唯一入口是
 * lib/plugin-undo.ts 的 pushPluginUndo，不许调用方直调 pushGlobalUndo）。
 * 撤销必须真实生效：undo 闭包调回同一服务端接口并校验返回，只报 toast 不算。
 *
 * 覆盖（撤销 = 逆操作）：
 *  - 卸载（installed 管家 / 卡片直卸 / 安装弹窗内卸载）→ 重装同一版本；
 *  - 回滚 / 指定版本安装（版本时间轴）→ 重装回滚前版本；
 *  - 下架 / 隔离（管理台）→ reviewPlugin approve 恢复上架（须校验回 published）。
 * 不覆盖（裁决/语义原因，见各处注释）：
 *  - 停用：批 E K15 的 sonner action 撤销在位，本线不动；
 *  - 删除评价：服务端 DELETE，不可逆，无恢复接口；
 *  - 隐藏/恢复评价、精选开关：开关型操作，点第二次即反向，无需撤销条。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  UNDO_WINDOW_MS,
  __resetGlobalUndoForTests,
  peekGlobalUndo,
  popGlobalUndo,
} from '@/lib/undo-stack'
import {
  PLUGIN_UNDO_SUBLABEL,
  buildPluginUndoEntry,
  guardPluginUndo,
  pushPluginUndo,
} from '@/lib/plugin-undo'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('plugin-undo：条目形状', () => {
  it('buildPluginUndoEntry：kind/label/窗口 8 秒/count 1，副标题不用收藏的回收站文案', () => {
    const before = Date.now()
    const entry = buildPluginUndoEntry({
      kind: 'plugin.uninstall',
      label: '已卸载「X」',
      undo: async () => ({ ok: true }),
    })
    expect(entry.kind).toBe('plugin.uninstall')
    expect(entry.label).toBe('已卸载「X」')
    expect(entry.sublabel).toBe(PLUGIN_UNDO_SUBLABEL)
    expect(entry.sublabel).not.toContain('回收站')
    expect(entry.count).toBe(1)
    expect(entry.createdAt).toBeGreaterThanOrEqual(before)
    expect(entry.expiresAt - entry.createdAt).toBe(UNDO_WINDOW_MS)
    expect(PLUGIN_UNDO_SUBLABEL).toBe('8 秒内可撤销 · Ctrl+Z 也可以')
  })

  it('undo-stack 的 UndoableKind 含本线 5 个 plugin kind', () => {
    const stack = overlaySource('src/lib/undo-stack.ts')
    for (const kind of [
      "'plugin.uninstall'",
      "'plugin.rollback'",
      "'plugin.version-install'",
      "'plugin.delist'",
      "'plugin.quarantine'",
    ]) {
      expect(stack).toContain(kind)
    }
    // plugin kind 不可合并（只收藏类可合并）：同 kind 连续两条不合成一条
    expect(stack).not.toMatch(/MERGEABLE_KINDS[^;]*plugin\./)
  })
})

describe('guardPluginUndo：单 flight + 失败可重试', () => {
  it('成功只跑一次：两次调用底层只执行一次，都返回 ok', async () => {
    let runs = 0
    const guarded = guardPluginUndo(async () => {
      runs += 1
      return { ok: true }
    })
    await expect(guarded()).resolves.toEqual({ ok: true })
    await expect(guarded()).resolves.toEqual({ ok: true, message: '已撤销' })
    expect(runs).toBe(1)
  })

  it('并发两次调用共享同一次执行', async () => {
    let runs = 0
    const guarded = guardPluginUndo(async () => {
      runs += 1
      await new Promise((r) => setTimeout(r, 5))
      return { ok: true }
    })
    const [a, b] = await Promise.all([guarded(), guarded()])
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(true)
    expect(runs).toBe(1)
  })

  it('失败不锁死：失败后可重试，成功后才锁死', async () => {
    let runs = 0
    const guarded = guardPluginUndo(async () => {
      runs += 1
      if (runs === 1) return { ok: false, message: '先失败一次' }
      return { ok: true }
    })
    await expect(guarded()).resolves.toEqual({ ok: false, message: '先失败一次' })
    await expect(guarded()).resolves.toEqual({ ok: true })
    await expect(guarded()).resolves.toEqual({ ok: true, message: '已撤销' })
    expect(runs).toBe(2)
  })

  it('抛错收敛成 { ok:false, message }，不向调用方抛', async () => {
    const guarded = guardPluginUndo(async () => {
      throw new Error('网络断了')
    })
    await expect(guarded()).resolves.toEqual({ ok: false, message: '网络断了' })
  })
})

describe('pushPluginUndo：进全局栈（撤销条 + Ctrl+Z 共用）', () => {
  beforeEach(() => __resetGlobalUndoForTests())
  afterEach(() => __resetGlobalUndoForTests())

  it('压栈后 peek 是该条目；pop 出来执行 undo，状态真实恢复', async () => {
    let restored = false
    pushPluginUndo({
      kind: 'plugin.uninstall',
      label: '已卸载「X」',
      undo: async () => {
        restored = true
        return { ok: true }
      },
    })
    expect(peekGlobalUndo()?.kind).toBe('plugin.uninstall')
    expect(peekGlobalUndo()?.label).toBe('已卸载「X」')
    const entry = popGlobalUndo()
    expect(entry).toBeDefined()
    await expect(entry!.undo()).resolves.toEqual({ ok: true })
    expect(restored).toBe(true)
    expect(peekGlobalUndo()).toBeNull()
  })

  it('8 秒窗口外 peek 不到（条消失 = 撤销失效，与 UndoBar 同口径）', () => {
    pushPluginUndo({
      kind: 'plugin.delist',
      label: '已下架「X」',
      undo: async () => ({ ok: true }),
    })
    expect(peekGlobalUndo(Date.now() + UNDO_WINDOW_MS + 1)).toBeNull()
  })
})

describe('B5 接入：插件市场 destructive 操作走 pushPluginUndo', () => {
  const installed = overlaySource('src/app/marketplace/installed/page.tsx')
  const card = overlaySource('src/components/plugins/plugin-card.tsx')
  const installModal = overlaySource('src/components/plugins/plugin-install-modal.tsx')
  const timeline = overlaySource('src/components/plugins/plugin-version-timeline.tsx')
  const admin = overlaySource('src/app/admin/plugins/page.tsx')

  it('卸载三路都接撤销：管家页 / 卡片直卸 / 安装弹窗内卸载', () => {
    expect(installed).toContain('pushPluginUndo')
    expect(installed).toContain("kind: 'plugin.uninstall'")
    expect(card).toContain('pushPluginUndo')
    expect(card).toContain("kind: 'plugin.uninstall'")
    expect(installModal).toContain('pushPluginUndo')
    expect(installModal).toContain("kind: 'plugin.uninstall'")
  })

  it('回滚与指定版本安装接撤销：时间轴重装回滚前版本', () => {
    expect(timeline).toContain('pushPluginUndo')
    expect(timeline).toContain("kind: 'plugin.rollback'")
    // R7 改写（2026-11-30）：version-install 的 kind 经 pushVersionUndo
    // 参数传入（pushVersionUndo('plugin.version-install', …)，撤销为重装
    // 操作前版本 + 重应用其清单），不在 pushPluginUndo 对象字面量里写
    // `kind: '...'`；旧断言按对象字面量形状写故假红。断言调用点实参。
    expect(timeline).toContain("pushVersionUndo('plugin.version-install'")
  })

  it('下架 / 隔离接撤销：管理台以 approve 恢复上架', () => {
    expect(admin).toContain('pushPluginUndo')
    expect(admin).toContain("kind: 'plugin.delist'")
    expect(admin).toContain("kind: 'plugin.quarantine'")
    expect(admin).toContain("reviewPlugin(plugin.slug, 'approve')")
  })

  it('调用方只走 pushPluginUndo，不直调 pushGlobalUndo（唯一入口）', () => {
    for (const src of [installed, card, installModal, timeline, admin]) {
      expect(src).not.toContain('pushGlobalUndo')
    }
  })

  it('停用撤销不动：批 E K15 的 sonner action 原样在位', () => {
    expect(installed).toContain("action: { label: '撤销', onClick: () => void handleEnable(item) }")
  })
})

describe('UndoBar：非收藏条目不冒用收藏文案与回收站入口', () => {
  const bar = overlaySource('src/components/undo-bar.tsx')

  it('副标题取条目自带 sublabel，缺省才用收藏通用文案', () => {
    expect(bar).toContain('top.sublabel ?? UNDO_SUBLABEL')
  })

  it('「查看回收站」只在条目带 trashRef 时出现（插件条目无回收站）', () => {
    expect(bar).toContain('top.trashRef')
    expect(bar).toContain('查看回收站')
    expect(bar).toContain('/favorites/trash')
  })
})

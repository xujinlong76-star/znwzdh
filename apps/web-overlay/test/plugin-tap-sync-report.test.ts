/**
 * F4 档 3：订阅源同步的条数台账必须一路带到管理员眼前。
 *
 * 改之前（apps/api/src/routes/plugins.ts 的 POST /api/plugins/taps/:id/sync）：
 *   - `if (!validated.ok) continue` / `if (existingNames.has(...)) continue` 什么都不留，
 *     管理员只看到 toast「发现 40 个条目，成功导入/更新 3 个」——剩下 37 个是重名、
 *     清单不合规、写库失败，还是被上限截断？无从判断，也谈不上修订阅源；
 *   - `targetTap.pluginCount = fetchedCount` 把「抓到多少条」当成「本源有几个插件」
 *     写进订阅源记录，列表徽标于是长期虚高；
 *   - 更早修好的 `truncated` 字段其实没人读：客户端类型里连声明都没有。
 *
 * 现在服务端逐因回传，界面必须一个不落地渲染，并且不许再写「导入/更新」
 * （本源从来没有更新已存在插件的路径，只有跳过）。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

function existsRead(p: string): boolean {
  try {
    readFileSync(p)
    return true
  } catch {
    return false
  }
}

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsRead(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

function repoFile(rel: string): string {
  const p = resolve(HERE, '..', '..', '..', rel)
  if (!existsRead(p)) throw new Error('无法定位仓库文件 ' + rel + '（' + p + '）')
  return readFileSync(p, 'utf8')
}

/** 只留代码：注释里会引用「导入/更新」当反面教材，全文断言会被自己顶穿 */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/**
 * 2026-11-08：插件路由按连续区间拆成 routes/plugins.ts（barrel）+ routes/plugins/p1..p5.ts。
 * 本守卫断言的是 taps 同步的实现细节，故读取**拼接后的全部源码**（拼接顺序与原文件一致），
 * 而不是只读 barrel —— 否则断言会全部落空，变成假绿。
 * B3 异步化：同步执行体已从 p5 路由抽出（路由只入队）；P14-C2 拆表后
 * 执行体住在 apps/api/src/tap-sync-service.ts（手动任务与每日任务共用），
 * 故把执行体文件也拼进来——断言的是「同步实现」本身，不论它住在路由还是执行体。
 */
const route = [
  'apps/api/src/routes/plugins.ts',
  'apps/api/src/routes/plugins/p1-market-browse.ts',
  'apps/api/src/routes/plugins/p2-detail-and-tools.ts',
  'apps/api/src/routes/plugins/p3-versions-and-reviews.ts',
  'apps/api/src/routes/plugins/p4-publish-and-engage.ts',
  'apps/api/src/routes/plugins/p5-shortlinks-and-taps.ts',
  'apps/api/src/tap-sync-service.ts',
  'apps/api/src/jobs/tasks/plugin-tap-sync.task.ts',
]
  .map((f) => repoFile(f))
  .join('\n')
// 2026-12-04 巨型模块拆分批二：navhub-api 按域拆至 src/lib/navhub-api/ecosystem.ts，读入口+子模块合并源码，断言意图不变。
const client = overlayFile('src/lib/navhub-api.ts') + overlayFile('src/lib/navhub-api/ecosystem.ts')
const modal = overlayFile('src/components/plugins/plugin-taps-modal.tsx')

/** 服务端在 sync 响应里回传的台账字段 */
const LEDGER_FIELDS = [
  'fetchedCount',
  'processedCount',
  'importedCount',
  'updatedCount',
  'skippedDuplicate',
  'rejectedInvalid',
  'failedWrite',
  'truncated',
  'importCap',
] as const

describe('订阅源同步台账：服务端报了，客户端与界面都得接着', () => {
  it.each(LEDGER_FIELDS)('sync 响应回传 %s', (field) => {
    expect(new RegExp(`\\b${field}[,:]`).test(route)).toBe(true)
  })

  it.each(LEDGER_FIELDS)('客户端类型声明 %s（漏了就会被 hub 代理静默吃掉）', (field) => {
    const block = client.slice(client.indexOf('interface PluginTapSyncResult'))
    expect(new RegExp(`\\b${field}:`).test(block)).toBe(true)
  })

  it('界面把每一个非零去向都渲染出来，而不是只报导入数', () => {
    const handler = modal.slice(modal.indexOf('const handleSync'))
    for (const field of ['skippedDuplicate', 'rejectedInvalid', 'failedWrite', 'truncated', 'importCap', 'processedCount']) {
      expect(new RegExp(`res\\.${field}\\b`).test(handler)).toBe(true)
    }
    // 上限截断的尾巴要给出「还剩多少条没处理」和「请再次同步」，不能只说 truncated=true
    expect(handler).toContain('请再次同步')
  })

  it('有任何没导入的内容就用告警语气，不再一律 success', () => {
    const handler = modal.slice(modal.indexOf('const handleSync'))
    expect(handler).toMatch(/toast\.warning\(message\)/)
    expect(handler).toMatch(/res\.rejectedInvalid > 0 \|\| res\.failedWrite > 0 \|\| res\.truncated/)
  })

  it('更新已存在插件只走版本递增路径，且绝不劫持非 Tap 来源的同名插件（P14-C2）', () => {
    expect(codeOnly(modal)).not.toContain('导入/更新')
    // P14-C2 之前不存在更新路径、已存在同名一律跳过；现在版本严格递增才更新，
    // 且仅 source='tap' 的插件可被更新（用户/种子同名插件按重名跳过、不被劫持）。
    expect(route).toContain('skippedDuplicate += 1')
    expect(route).toContain('comparePluginVersions(manifest.version, existing.version) > 0')
    expect(route).toContain('existing.source !== "tap"')
    expect(route).toContain('updatedCount++')
    // 更新后回 pending 并入队复检，不静默上架
    expect(route).toContain('enqueueRecheck(updated.slug, manifest)')
    expect(route).not.toContain('updatePlugin(manifest')
  })

  it('同步失败进弹窗内持久错误，不只靠瞬态 toast', () => {
    // toast 约 4 秒就消失：失败原因必须留在对应订阅源行内（与 addError 同范式）。
    // 2026-12-09 CI 实证：只靠 toast 时断言窗口错过即整链路假红，管理员同理看不到失败原因。
    expect(modal).toContain('const [syncError, setSyncError]')
    const handler = modal.slice(modal.indexOf('const handleSync'))
    // 两条失败路径（ok:false 防御分支 + catch）都必须落持久错误：
    // 只查「出现过」会被另一条顶替（变异验证实证），故按 catch 段单独断言。
    const catchBlock = handler.slice(handler.indexOf('} catch (err) {'))
    expect(catchBlock).toContain('setSyncError({ tapId: id, message: reason })')
    expect(handler.split('setSyncError({ tapId: id, message: reason })').length - 1).toBeGreaterThanOrEqual(2)
    expect(modal).toContain('data-testid="tap-sync-error"')
    expect(modal).toContain('同步失败：{syncError.message}')
    // 200 + ok:false 不许静默：防御分支同样落持久错误
    expect(handler).toContain('同步订阅源失败：${reason}')
  })

  it('远端 200 但清单不是 JSON 时报人话原因，不漏引擎 SyntaxError', () => {
    expect(route).toContain('订阅源清单不是有效的 JSON')
  })

  it('徽标的 N 是「本源在市场里可见的条数」，不是抓到的条数', () => {
    // P14-C2：pluginCount = 导入 + 更新 + 已有同名（本源在市场里占的位置数）
    expect(route).toContain('const pluginCount = importedCount + updatedCount + skippedDuplicate')
    expect(route).not.toContain('pluginCount = fetchedCount')
    expect(modal).toContain('市场内 {tap.pluginCount ?? 0} 个插件')
  })
})

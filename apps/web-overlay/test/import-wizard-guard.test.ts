import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  buildDedupReport,
  buildLocalFingerprintIndex,
  collectSkippedItems,
  freezeExecutionPlan,
  isAllSkippedSummary,
} from '../src/lib/import-dedup-report'

/**
 * 第 2 批第 11 项「导入向导补完」守卫测试。
 *
 * 大多是源码级断言：向导是纯客户端组件（node 环境、无 jsdom），
 * 行为级覆盖在 import-dedup-report.test.ts；这里钉住的是
 * “绝不能悄悄变回去”的诚实性红线：上限、取消、撤销、数字同源、无假功能。
 */

/**
 * #487（a508c5dd）把导入器拆成 6 个文件：主文件 + input/lock/mode/summary/meta。
 * 守卫钉的是「导入器整体」的行为不变量，读 6 文件拼接后的源码；断言本身一个字没动，
 * 拼接顺序固定（主文件在前），跨文件拼接不产生新锚点（逐项核对见 PR 说明）。
 */
const IMPORTER_FILES = [
  'bookmark-importer.tsx',
  'bookmark-importer-input.tsx',
  'bookmark-importer-lock.tsx',
  'bookmark-importer-mode.tsx',
  'bookmark-importer-summary.tsx',
  'bookmark-importer-meta.ts',
]
const IMPORTER = IMPORTER_FILES.map((f) =>
  readFileSync(fileURLToPath(new URL(`../src/components/${f}`, import.meta.url)), 'utf8'),
).join('\n')
const HOOK = readFileSync(
  fileURLToPath(new URL('../src/hooks/useFavorites.ts', import.meta.url)),
  'utf8',
)
const REPORT = readFileSync(
  fileURLToPath(new URL('../src/lib/import-dedup-report.ts', import.meta.url)),
  'utf8',
)
const WORKBENCH = readFileSync(
  fileURLToPath(new URL('../src/lib/import-workbench.ts', import.meta.url)),
  'utf8',
)
const UNDO = readFileSync(
  fileURLToPath(new URL('../src/lib/undo-stack.ts', import.meta.url)),
  'utf8',
)
const PARSER = readFileSync(
  fileURLToPath(new URL('../src/lib/favorites-export-import.ts', import.meta.url)),
  'utf8',
)
const ROLLBACK = readFileSync(
  fileURLToPath(new URL('../src/lib/import-rollback-snapshot.ts', import.meta.url)),
  'utf8',
)
const LOCK = readFileSync(
  fileURLToPath(new URL('../src/lib/import-vault-lock.ts', import.meta.url)),
  'utf8',
)

/** 只留代码，注释里的提及不算命中（字符串安全剥离行注释与块注释） */
function codeOnly(source: string): string {
  let out = ''
  let i = 0
  let st = 'code'
  while (i < source.length) {
    const c = source[i]
    const n = source[i + 1]
    if (st === 'code') {
      if (c === '/' && n === '*') { out += '  '; i += 2; st = 'block'; continue }
      if (c === '/' && n === '/') { out += '  '; i += 2; st = 'line'; continue }
      if (c === "'" || c === '"' || c === '`') { out += c; i++; st = c; continue }
      if (c === '\\') { out += c + (n ?? ''); i += 2; continue }
      out += c; i++; continue
    }
    if (st === 'line') { if (c === '\n') { out += '\n'; st = 'code' } else out += ' '; i++; continue }
    if (st === 'block') { if (c === '*' && n === '/') { out += '  '; i += 2; st = 'code'; continue } out += c === '\n' ? '\n' : ' '; i++; continue }
    out += c
    if (c === '\\') { out += n ?? ''; i += 2; continue }
    if (c === st) st = 'code'
    i++
  }
  return out
}

const CODE = codeOnly(IMPORTER)
const HOOK_CODE = codeOnly(HOOK)
const ROLLBACK_CODE = codeOnly(ROLLBACK)

describe('向导步骤机与无障碍', () => {
  it('4 步步骤条存在，当前步 aria-current="step"，不可点击跳步前进', () => {
    expect(IMPORTER).toContain('WIZARD_STEPS')
    expect(IMPORTER).toContain("aria-current={current ? 'step' : undefined}")
    expect(IMPORTER).toContain('aria-disabled={!current}')
    // 只有已完成的步骤是按钮（可回退），未来步骤是纯文本
    expect(IMPORTER).toContain('回到第 ${s} 步')
  })

  // 第 3 批第 1 项取代了本批「不加 CSV」的决定：Reddit / GitHub 的导出就是 CSV，
  // 但 .csv / .js 只许出现在社交来源分支，浏览器书签仍只认原来的 4 种格式。
  it('Step 1 的 .csv / .js 只在社交来源出现：浏览器书签仍只认 4 种格式', () => {
    expect(IMPORTER).toContain("accept={sourceKind === 'social' ? '.html,.htm,.md,.json,.txt,.csv,.js' : '.html,.htm,.md,.json,.txt'}")
    expect(IMPORTER).toContain("'.html,.htm,.md,.json,.txt'")
    expect(IMPORTER).toContain("'.html,.htm,.md,.json,.txt,.csv,.js'")
  })

  it('Step 2 只读、Step 3 可编辑：预览态勾选框被禁用', () => {
    expect(IMPORTER).toContain('disabled={step === 2 || mode === \'public\'}')
    expect(IMPORTER).toContain('disabled={step === 2 || b.publicLocked || mode === \'private\'}')
  })
})

describe('上限与超限诚实', () => {
  it('文件超 10 MB 在 Step 1 硬拦：读文件前查 size，不读文件', () => {
    expect(IMPORTER).toContain('file.size > IMPORT_MAX_FILE_BYTES')
    expect(IMPORTER).toContain('文件超过 10 MB 上限')
    expect(REPORT).toContain('IMPORT_MAX_FILE_BYTES = 10 * 1024 * 1024')
    expect(REPORT).toContain('IMPORT_MAX_ITEMS = 5000')
  })

  it('超限 totalMatched 必须是真实命中总数，拿不到就写“可能还有更多”，不许编数字', () => {
    expect(IMPORTER).toContain('条上限，文件可能还有更多')
    expect(IMPORTER).toContain('文件共约 ${parseMeta.totalMatched} 条链接')
    expect(PARSER).toContain('totalMatched')
    expect(PARSER).toContain('truncated')
  })

  it('预览分页每页 50 条固定', () => {
    expect(IMPORTER).toContain('IMPORT_PREVIEW_PAGE_SIZE')
    expect(IMPORTER).toContain('每页 50 条')
    expect(REPORT).toContain('IMPORT_PREVIEW_PAGE_SIZE = 50')
  })

  it('个人收藏写入每 100 条一次 importJson，chunk 间让出主线程', () => {
    expect(IMPORTER).toContain('IMPORT_PRIVATE_CHUNK_SIZE')
    expect(IMPORTER).toContain('requestAnimationFrame')
    expect(REPORT).toContain('IMPORT_PRIVATE_CHUNK_SIZE = 100')
  })
})

describe('数字同源：报告、确认文案、汇总页同一份来源', () => {
  it('执行读冻结清单：handleImport 先 freezeExecutionPlan 再执行', () => {
    expect(IMPORTER).toContain('freezeExecutionPlan(dedupReport)')
    expect(IMPORTER).toContain('executeImport(plan, skipped)')
    // 确认文案的数字来自同一份 plan，不另算
    expect(IMPORTER).toContain('confirmPlan.privateCount')
    expect(IMPORTER).toContain('confirmPlan.publicCount')
  })

  it('不存在第二处独立计数逻辑：imported 不许再拿 valid.length 冒充新增', () => {
    expect(HOOK_CODE).not.toContain('imported: valid.length')
    expect(HOOK_CODE).toContain('return { ok: true, imported, updated, alreadyExisted, addedSiteIds, skippedInvalid: skippedInvalid + extraSkippedInvalid }')
  })

  it('importJson 合并键是指纹，不是 siteId；去重报告按指纹判 exists-local 并计入跳过', () => {
    expect(HOOK_CODE).toContain('fingerprintUrl(ex.href)')
    expect(HOOK_CODE).toContain('const byFingerprint = new Map<string, number>()')
    expect(HOOK_CODE).toContain('const fingerprintAt = byFingerprint.get(fp)')
    expect(HOOK_CODE).toContain('alreadyExisted++')
    expect(HOOK_CODE).toContain('addedSiteIds')
    // 运行时行为断言：同指纹不同追踪参数在去重报告中判为 exists-local、默认不重复导入
    const localIndex = buildLocalFingerprintIndex([
      { siteId: 'local-1', title: 'Example', href: 'https://example.com/docs' },
    ])
    const report = buildDedupReport(
      [{ siteId: 'imp-1', title: 'Example', href: 'https://example.com/docs/?utm_source=test' }],
      localIndex,
      { mode: 'private', publicIndex: [] },
    )
    expect(report.counts['exists-local']).toBe(1)
    expect(report.counts.new).toBe(0)
    expect(collectSkippedItems(report)).toHaveLength(1)
    const plan = freezeExecutionPlan(report)
    expect(plan.privateCount).toBe(0)
    expect(isAllSkippedSummary(plan, 0)).toBe(true)
  })

  it('三处只 import fingerprintUrl，不各写一份归一化', () => {
    expect(PARSER).toContain("import { fingerprintUrl } from './import-workbench'")
    expect(REPORT).toContain("import { fingerprintUrl, inspectPrivacy } from './import-workbench'")
    // 解析层不再用 sanitize 结果做比对键
    expect(PARSER).not.toContain('seenUrls')
  })
})

describe('取消诚实', () => {
  it('取消只在 chunk 边界生效，汇总写“已取消，未导入”，不说“导入完成”', () => {
    expect(IMPORTER).toContain('cancelRequestedRef')
    expect(IMPORTER).toContain('已取消，未导入')
    expect(IMPORTER).toContain('停在 chunk 边界')
    expect(IMPORTER).toContain('导入已取消')
  })

  it('部分失败停在该 chunk，给“重试剩余”与“下载剩余清单”', () => {
    expect(IMPORTER).toContain('重试剩余')
    expect(IMPORTER).toContain('下载剩余清单')
    expect(IMPORTER).toContain('retryRemaining')
  })
})

describe('撤销诚实', () => {
  it('UndoableKind 有 favorite.import-batch，撤销删同一批 addedSiteIds', () => {
    expect(UNDO).toContain("'favorite.import-batch'")
    expect(IMPORTER).toContain("kind: 'favorite.import-batch'")
    expect(IMPORTER).toContain('snapshotAndRemoveLocal(addedSiteIds')
  })

  it('汇总页分开写：个人收藏可撤销，公共库已提交不可撤销', () => {
    expect(IMPORTER).toContain('条可撤销；公共库')
    expect(IMPORTER).toContain('条已提交，不可撤销')
  })

  it('汇总页持久撤销按钮文案点名 30 天回收站', () => {
    expect(IMPORTER).toContain('删除本次导入的 ${addedCount} 条（可在回收站找回 30 天）')
    expect(IMPORTER).toContain('撤销本次导入')
  })
})

describe('汇总页诚实', () => {
  it('全部跳过时不说“导入完成”，说“没有新增内容：N 条均已存在”', () => {
    expect(IMPORTER).toContain('没有新增内容：')
    expect(IMPORTER).toContain('条均已存在')
  })

  it('B-2：汇总跳过数从冻结 plan / 报告派生，isAllSkippedSummary 真正被汇总页用', () => {
    // 跳过 = totalParsed - totalSelected，不许再拿 writePrivate 的 alreadyExisted（恒为 0）
    expect(IMPORTER).toContain('isAllSkippedSummary(importResult.plan')
    expect(IMPORTER).toContain('collectSkippedItems(dedupReport)')
    expect(IMPORTER).toContain('skippedCount: skipped?.skippedCount')
    expect(IMPORTER).not.toContain('跳过（已存在）{importResult.privateAlreadyExisted}')
  })

  it('B-2：0 选中也能进 Step 4 看全跳过汇总（下一步按钮不再因 0 选中禁用）', () => {
    expect(IMPORTER).not.toContain('disabled={counts.privateSelected + counts.publicSelected === 0}')
    expect(IMPORTER).toContain('下一步：查看全跳过汇总')
    expect(IMPORTER).toContain('查看汇总（没有新增内容）')
  })

  it('B-3：解析器被丢的重复条进 droppedDuplicates，stage 对原始命中清单建报告', () => {
    expect(PARSER).toContain('droppedDuplicates')
    expect(IMPORTER).toContain('droppedDuplicates')
    expect(IMPORTER).toContain('[...parsed, ...(dropped ?? [])]')
    // 旧注释声称“原始解析产物未做 href 去重”是错的：解析器先去重，报告靠 droppedDuplicates 补
    expect(IMPORTER).not.toContain('未做 href 去重')
    // 两处数字互不重叠：批内重复丢弃与解析跳过不再双算同一条
    expect(IMPORTER).toContain('批内重复丢弃 {parseMeta?.duplicates ?? 0} 条')
  })

  it('B-4：verdict 查询按条目 id 建键，dup 不许再按指纹覆盖保留条', () => {
    expect(IMPORTER).not.toContain('reportByFp')
    expect(IMPORTER).not.toContain('reportItemByFp')
    expect(IMPORTER).toContain('reportItemById')
    expect(IMPORTER).toContain('id: verdict.id')
    expect(IMPORTER).toContain('activeVariantForKept')
    expect(IMPORTER).toContain('改用这一条')
  })

  it('B-5：importJson 检查 persist 返回值，失败返回 ok:false；首 chunk 成功计数保留', () => {
    expect(HOOK).toContain('if (!persist(merged))')
    expect(HOOK).toContain("error: '本地存储不可用'")
    // writePrivate 停在失败 chunk：首 chunk 的 imported / updated / alreadyExisted 不许按 ok 清零
    expect(IMPORTER).toContain('privateImported: privateResult.imported,')
    expect(IMPORTER).toContain('privateUpdated: privateResult.updated,')
    expect(IMPORTER).not.toContain('privateResult.ok ? privateResult.imported : 0')
    // 已写入前缀可撤销：撤销推送条件不再要求 privateResult.ok
    expect(IMPORTER).not.toContain('(addedCount > 0 || updatedCount > 0) && privateResult.ok')
    expect(IMPORTER).toContain('if (addedCount > 0 || updatedCount > 0) {')
  })

  it('“查看导入结果”只跳 /favorites，不做假高亮', () => {
    expect(IMPORTER).toContain('查看导入结果')
    expect(CODE).not.toContain('已高亮')
    expect(CODE).not.toContain('highlight=')
  })

  it('2xx 读不出条数仍记未确认（沿用旧台账口径）', () => {
    expect(IMPORTER).toContain('unconfirmedCount += chunk.length')
    expect(IMPORTER).toContain('未能确认')
  })
})

describe('隐私门：私密 URL 不得出端（commit 3，铁律「隐私链接不出端」）', () => {
  it('AI 归类先经 splitOutboundItems 分流：fetch 体只吃 outbound 分片', () => {
    expect(IMPORTER).toContain('splitOutboundItems')
    expect(IMPORTER).toContain('splitOutboundItems(listToProcess)')
    expect(IMPORTER).toContain('const { outbound, localOnly } = splitOutboundItems(listToProcess)')
    // 分片循环的输入必须是 outbound，不许再直接切未分流的 listToProcess
    expect(IMPORTER).toContain('outbound.slice(i, i + chunkSize)')
    expect(IMPORTER).not.toContain('listToProcess.slice(i, i + chunkSize)')
    // fetch 体仍按原口径拼 chunk（非私密项行为不变），且体里不许出现 localOnly
    expect(IMPORTER).toContain("fetch('/api/hub/sites/batch-classify'")
    expect(IMPORTER).toContain('items: chunk.map((b) => ({ id: b.id, title: b.title, url: b.url, folder: b.folder }))')
    expect(IMPORTER).not.toContain('localOnly.map')
    expect(IMPORTER).not.toContain('localOnly.slice')
  })

  it('私密项留在本地：AI 按钮后徽章如实报出未发给 AI 的条数', () => {
    expect(IMPORTER).toContain('aiLocalOnlyCount')
    expect(IMPORTER).toContain('setAiLocalOnlyCount(localOnly.length)')
    expect(IMPORTER).toContain('条私密仅本地归类，未发给 AI')
  })

  it('门是 commit 2 可复用的 helper：探针 hook 点写明在 import-workbench，不发明探针端点', () => {
    expect(WORKBENCH).toContain('export function splitOutboundItems')
    expect(WORKBENCH).toContain('export function isOutboundSafe')
    // commit 2（健康探针）的占位实现必须是真代码而非注释：未体检默认值工厂在位
    expect(WORKBENCH).toContain('export function createUncheckedHealth')
    expect(WORKBENCH).toContain('未检·私密')
    // 本 commit 不建探针端点：向导里不许出现探针 fetch
    expect(IMPORTER).not.toContain('probeCandidates')
    expect(IMPORTER).not.toContain('/api/hub/sites/batch-probe')
  })
})

describe('隐私红线与快照', () => {
  it('private-blocked 的公共投稿在任何步骤都不可勾选', () => {
    expect(REPORT).toContain("verdict === 'private-blocked'")
    expect(IMPORTER).toContain('publicLocked')
  })

  it('sessionStorage 只存指纹/标题/URL 级快照，不存文件原文；刷新后文件需重选，文案写明', () => {
    expect(IMPORTER).toContain('IMPORT_WIZARD_RESUME_KEY')
    expect(IMPORTER).toContain('文件原文未保存')
    expect(IMPORTER).not.toContain('sessionStorage.setItem(IMPORT_WIZARD_RESUME_KEY, JSON.stringify({ version: 1, mode, rawText')
  })
})

describe('落库前回滚快照（commit 5 基线回退版）', () => {
  it('executeImport 在任何写入前建回滚点：快照调用点在个人收藏写入之前', () => {
    expect(IMPORTER).toContain('prepareImportRollbackPoint(')
    expect(IMPORTER).toContain('const prepared = await prepareImportRollbackPoint(')
    expect(IMPORTER).toContain('IMPORT_ROLLBACK_LABEL')
    // 调用点顺序：建快照在 writePrivate 之前（公共投稿也在其后）
    expect(IMPORTER.indexOf('const prepared = await prepareImportRollbackPoint(')).toBeLessThan(
      IMPORTER.indexOf('await writePrivate(toPrivate,'),
    )
  })

  it('无快照不落库：建不出来就 setError 并 return，不执行写入', () => {
    expect(IMPORTER).toContain('if (!prepared.ok)')
    expect(IMPORTER).toContain('setError(prepared.reason)')
    expect(IMPORTER).toContain('readCurrentFoldersForRollback()')
  })

  it('Step 4 确认区明示降级状态：基线文案在场，绝不写成已接入工作区快照', () => {
    expect(IMPORTER).toContain('IMPORT_ROLLBACK_BASELINE_NOTICE')
    expect(IMPORTER).toContain('isImportRollbackProviderAvailable()')
    expect(IMPORTER).not.toContain('已接入工作区快照')
  })

  it('汇总页有回滚快照恢复入口：按实际层级写文案 + “恢复到导入前”按钮', () => {
    expect(IMPORTER).toContain('describeImportRollbackTier(rollbackPoint.tier)')
    expect(IMPORTER).toContain('恢复到导入前（回滚快照）')
    expect(IMPORTER).toContain('restoreImportRollbackSnapshot(rollbackPoint)')
    expect(IMPORTER).toContain('restoreImportRollback')
  })

  it('不自造第二套快照系统：无 SnapshotTrigger / before_bookmark_import / WorkspaceState', () => {
    expect(IMPORTER).not.toContain('before_bookmark_import')
    expect(IMPORTER).not.toContain('SnapshotTrigger')
    expect(IMPORTER).not.toContain('WorkspaceState')
    expect(IMPORTER).not.toContain('PreviewSession')
    expect(IMPORTER).not.toContain('computePreviewDraft')
    expect(ROLLBACK_CODE).not.toContain('before_bookmark_import')
    expect(ROLLBACK_CODE).not.toContain('SnapshotTrigger')
    expect(ROLLBACK_CODE).not.toContain('interface WorkspaceState')
    expect(ROLLBACK_CODE).not.toContain('PreviewSession')
    expect(ROLLBACK_CODE).not.toContain('computePreviewDraft')
  })

  it('桥接只委托不伪造：读 window.__navhubWorkspaceSnapshots，无提供方走基线', () => {
    expect(ROLLBACK).toContain('window?.__navhubWorkspaceSnapshots')
    expect(ROLLBACK).toContain('takeSnapshot')
    expect(ROLLBACK).toContain('restoreSnapshot')
    // 不伪造的真代码形态：提供方形状不对（无任一快照方法）按无提供方返回 null
    expect(ROLLBACK).toContain("typeof provider.takeSnapshot !== 'function' && typeof provider.restoreSnapshot !== 'function'")
    // 独立库，不混用收藏同步发件箱的库
    expect(ROLLBACK).toContain('navhub_import_rollback_v1')
    expect(ROLLBACK).not.toContain('navhub_favorites_sync_v1')
    // 只存收藏口径 payload + 指纹摘要，不存原始文件
    expect(ROLLBACK).toContain('绝不存原始文件')
  })
})

describe('Step 4 加密上锁（commit 6）', () => {
  it('第 4 步已改名加密上锁：步骤机与下一步按钮同改', () => {
    expect(IMPORTER).toContain("title: '加密上锁'")
    expect(IMPORTER).toContain("hint: '口令 + 恢复密钥，信封进云端金库'")
    expect(IMPORTER).toContain('下一步：加密上锁')
    expect(IMPORTER).not.toContain("title: '确认与导入'")
  })

  it('上锁链路接线齐全：口令强度 → 信封生成 → POST/GET import-sync', () => {
    expect(IMPORTER).toContain('getVaultPasswordStrength(')
    expect(IMPORTER).toContain('buildImportVaultItems(')
    expect(IMPORTER).toContain('encryptVaultV2(')
    expect(IMPORTER).toContain('saveImportVaultEnvelope(')
    expect(IMPORTER).toContain('fetchImportVaultEnvelope(')
    // 成功后拉取验证用恢复密钥解密，不是只信 POST 200
    expect(IMPORTER).toContain('decryptVaultV2WithRecoveryKey(')
    // 成功后清理回滚快照只清过期/超量（prune），在用的回滚点留给汇总页恢复入口
    expect(IMPORTER).toContain('pruneImportRollbackSnapshots(')
    expect(IMPORTER).not.toContain('deleteImportRollbackSnapshot(')
  })

  it('恢复密钥一次性展示：6-6-6-6 分组 + 下载/打印，同步成功后隐藏全文', () => {
    expect(IMPORTER).toContain('formatRecoveryKey(')
    expect(IMPORTER).toContain('下载恢复密钥')
    expect(IMPORTER).toContain('打印恢复密钥')
    expect(IMPORTER).toContain('我已下载或抄存恢复密钥')
    expect(IMPORTER).toContain('已隐藏全文')
    expect(LOCK).toContain('只在生成时显示一次')
    expect(LOCK).toContain('不再全文显示')
  })

  it('I5 承诺边界：文案含边界表述，且不含本地已加密的断言', () => {
    expect(IMPORTER).toContain('IMPORT_VAULT_LOCK_BOUNDARY_COPY')
    expect(LOCK).toContain('加密覆盖的是本次导入的信封')
    expect(LOCK).toContain('同步到云端金库')
    expect(LOCK).toContain('本地收藏')
    expect(LOCK).toContain('仍为明文')
    expect(LOCK).toContain('不会因本次导入而自动变加密')
    // 禁语只许出现在「禁止这样写」的注释里：去注释后断言
    expect(codeOnly(IMPORTER)).not.toContain('本地收藏已加密')
    expect(codeOnly(IMPORTER)).not.toContain('导入即加密落库')
    expect(codeOnly(LOCK)).not.toContain('本地收藏已加密')
    expect(codeOnly(LOCK)).not.toContain('导入即加密落库')
  })

  it('409 冲突有处理入口：current.envelope + conflictSnapshotId，不只弹通用错误', () => {
    expect(IMPORTER).toContain('IMPORT_VERSION_CONFLICT')
    expect(IMPORTER).toContain('conflictSnapshotId')
    expect(IMPORTER).toContain('以本机为准覆盖云端')
    expect(LOCK).toContain('拉取云端信封')
    expect(LOCK).toContain('快照')
  })

  it('413 超限有指引：512KB 上限 + 约 1370 条 + 分批', () => {
    expect(IMPORTER).toContain('IMPORT_VAULT_TOO_LARGE_COPY')
    expect(LOCK).toContain('512KB')
    expect(LOCK).toContain('1370')
    expect(LOCK).toContain('分批')
  })

  it('上锁失败/跳过不拦本地导入：确认导入块仍在，跳过是显式选择', () => {
    expect(IMPORTER).toContain('确认导入')
    expect(IMPORTER).toContain('跳过加密上锁')
    expect(IMPORTER).toContain('已跳过加密上锁：本次只做本地导入，云端不存信封。')
  })
})

describe('Step 4 缺分类预检（深扫 P2-1）', () => {
  it('确认前就标出缺分类的公共投稿条目：预检判定与 submitViaReview 的跳过条件同源', () => {
    // 预检 memo：按冻结清单的公共条目 join staging 行，查不到 categoryId 即列出
    expect(IMPORTER).toContain('publicNoCategoryItems')
    expect(IMPORTER).toContain('categoryIdBySlug.get(st.suggestedCategorySlug)')
    // 执行侧同一判定：submitViaReview 里查不到 id 就计 reviewSkippedNoCategory
    expect(IMPORTER).toContain('categoryIdBySlug.get(b.suggestedCategorySlug)')
    expect(IMPORTER).toContain('reviewSkippedNoCategory++')
    // 预检只在 Step 4 确认块里渲染，不进执行路径（不改“未分类不可投稿”政策）
    expect(IMPORTER).toContain('step === 4 && !importResult && !isImporting && confirmPlan')
  })

  it('Step 4 文案不再无条件承诺全部投稿：缺分类时写清审核将跳过它们并逐条列出原因', () => {
    expect(IMPORTER).toContain('公开投稿审核将跳过它们')
    expect(IMPORTER).toContain('缺少可挂载分类')
    expect(IMPORTER).toContain('返回第 3 步改绑分类')
    // 预检是警告不是拦截：确认按钮不因此禁用，私有导入不受影响
    expect(IMPORTER).toContain('确认后它们仍会进入个人收藏')
  })
})

import { Button } from '@/registry/new-york/ui/button'
import { Download, Loader2, Lock, ShieldCheck, Upload } from 'lucide-react'
import { getVaultPasswordStrength } from '@/lib/favorites-vault'
import { formatRecoveryKey } from '@/lib/vault'
import {
  isImportRollbackProviderAvailable,
  IMPORT_ROLLBACK_BASELINE_NOTICE,
  IMPORT_ROLLBACK_WORKSPACE_NOTICE,
} from '@/lib/import-rollback-snapshot'
import {
  IMPORT_RECOVERY_KEY_ONCE_COPY,
  IMPORT_VAULT_CONFLICT_COPY,
  IMPORT_VAULT_LOCK_BOUNDARY_COPY,
  IMPORT_VAULT_TOO_LARGE_COPY,
} from '@/lib/import-vault-lock'
import type { DedupReport, ExecutionPlan } from '@/lib/import-dedup-report'
import type { StagingItem } from '@/lib/import-workbench'
import type {
  ImportResult,
  VaultLockPhase,
  WizardStep,
} from './bookmark-importer-meta'

export interface BookmarkLockPanelProps {
  confirmPlan: ExecutionPlan
  dedupReport: DedupReport | null
  publicNoCategoryItems: StagingItem[]
  lockPhase: VaultLockPhase
  lockPassphrase: string
  setLockPassphrase: React.Dispatch<React.SetStateAction<string>>
  lockPassphraseConfirm: string
  setLockPassphraseConfirm: React.Dispatch<React.SetStateAction<string>>
  lockStrength: ReturnType<typeof getVaultPasswordStrength>
  lockRecoveryKey: string | null
  lockRecoverySaved: boolean
  setLockRecoverySaved: React.Dispatch<React.SetStateAction<boolean>>
  lockRevision: number | null
  lockError: string | null
  lockCleared: boolean
  lockConflict: { revision: number; itemCount: number; updatedAt: number; conflictSnapshotId: string; hint?: string } | null
  lockTooLarge: { limitBytes?: number; sizeBytes?: number } | null
  lockVerified: boolean | null
  lockVerifiedCount: number | null
  lockEnvelopeItemCount: number | null
  lockVerifying: boolean
  handleLockGenerate: () => Promise<void>
  handleLockDownloadKey: () => void
  handleLockPrintKey: () => void
  handleLockSync: (expectedRevisionOverride?: number) => Promise<void>
  handleLockSkip: () => void
  handleLockReset: () => void
  handleImport: () => Promise<void>
  setStep: React.Dispatch<React.SetStateAction<WizardStep>>
}

/**
 * Step 4 加密上锁 + 确认导入（从 BookmarkImporter 拆出；纯展示 + 回调，
 * 调用方在 step===4 && !importResult && !isImporting && confirmPlan 时渲染）。
 */
export function BookmarkLockPanel({
  confirmPlan,
  dedupReport,
  publicNoCategoryItems,
  lockPhase,
  lockPassphrase,
  setLockPassphrase,
  lockPassphraseConfirm,
  setLockPassphraseConfirm,
  lockStrength,
  lockRecoveryKey,
  lockRecoverySaved,
  setLockRecoverySaved,
  lockRevision,
  lockError,
  lockCleared,
  lockConflict,
  lockTooLarge,
  lockVerified,
  lockVerifiedCount,
  lockEnvelopeItemCount,
  lockVerifying,
  handleLockGenerate,
  handleLockDownloadKey,
  handleLockPrintKey,
  handleLockSync,
  handleLockSkip,
  handleLockReset,
  handleImport,
  setStep,
}: BookmarkLockPanelProps) {
  return (
    <>
      <div className="p-4 rounded-xl border border-border/80 bg-background/50 text-xs space-y-3" role="status">
        <p className="font-bold text-sm text-foreground flex items-center gap-2">
          <Lock className="w-4 h-4" aria-hidden="true" />加密上锁
        </p>
        <p className="leading-relaxed text-muted-foreground">{IMPORT_VAULT_LOCK_BOUNDARY_COPY}</p>
        {confirmPlan.privateCount === 0 ? (
          <p className="leading-relaxed text-muted-foreground">本次没有个人收藏条目，无需上锁：可直接点下方「确认导入」完成本地导入。</p>
        ) : lockPhase === 'locked' ? (
          <div className="space-y-2">
            <p className="leading-relaxed font-semibold text-foreground">
              已上锁并同步到云端金库：revision {lockRevision ?? '—'}
            </p>
            <p className="leading-relaxed text-muted-foreground">
              {lockVerifying
                ? '正在拉取验证：用恢复密钥解密云端信封…'
                : lockVerified === true
                  ? `已验证：云端拉取的信封可用恢复密钥解密，${lockVerifiedCount ?? lockEnvelopeItemCount ?? 0} 条与本机一致。`
                  : lockVerified === false
                    ? '拉取验证未通过：云端 revision 与本机不一致或解密失败，请点「重新上锁」重试。'
                    : '拉取验证未完成。'}
            </p>
            {lockRecoveryKey && (
              <p className="leading-relaxed text-muted-foreground">
                恢复密钥：{lockRecoveryKey.slice(0, 4)}••••••••••••••••••••（已隐藏全文，请以你保存的那份为准）
              </p>
            )}
            <p className="leading-relaxed text-muted-foreground">本地导入尚未执行：点下方「确认导入」完成本地写入。</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={handleLockReset} className="h-9 text-xs rounded-lg w-full sm:w-auto">重新上锁</Button>
            </div>
          </div>
        ) : lockPhase === 'skipped' ? (
          <div className="space-y-2">
            <p className="leading-relaxed text-muted-foreground">已跳过加密上锁：本次只做本地导入，云端不存信封。</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={handleLockReset} className="h-9 text-xs rounded-lg w-full sm:w-auto">重新上锁</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="import-lock-passphrase" className="font-semibold text-foreground">金库口令（至少 6 位）</label>
              <input
                id="import-lock-passphrase"
                type="password"
                autoComplete="new-password"
                value={lockPassphrase}
                onChange={(e) => setLockPassphrase(e.target.value)}
                disabled={lockPhase === 'encrypting' || lockPhase === 'syncing' || lockPhase === 'awaiting-save'}
                placeholder="设置本次导入信封的口令"
                className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs"
              />
              <input
                type="password"
                autoComplete="new-password"
                value={lockPassphraseConfirm}
                onChange={(e) => setLockPassphraseConfirm(e.target.value)}
                disabled={lockPhase === 'encrypting' || lockPhase === 'syncing' || lockPhase === 'awaiting-save'}
                placeholder="再输一次口令确认"
                aria-label="再输一次口令确认"
                className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs"
              />
              <p className="leading-relaxed text-muted-foreground">
                口令强度：{lockStrength.label}（{lockStrength.score}/4）；建议 12 位以上、大小写 + 数字 + 符号。口令只在本地用，绝不上传。
              </p>
            </div>
            {lockPhase === 'idle' && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" onClick={handleLockGenerate} className="h-9 text-xs gap-1.5 rounded-lg w-full sm:w-auto">
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />生成信封与恢复密钥（{confirmPlan.privateCount} 条个人收藏）
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={handleLockSkip} className="h-9 text-xs rounded-lg w-full sm:w-auto">跳过加密上锁</Button>
              </div>
            )}
            {lockPhase === 'encrypting' && (
              <p className="leading-relaxed text-muted-foreground flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />正在生成信封（口令派生约 600k 次，请稍候）…
              </p>
            )}
            {lockPhase === 'awaiting-save' && lockRecoveryKey && (
              <div className="space-y-2 rounded-lg border border-border/60 bg-background/40 p-2.5">
                <p className="leading-relaxed font-semibold text-foreground">恢复密钥（只显示一次）</p>
                <p className="font-mono text-base tracking-widest break-all text-foreground">{formatRecoveryKey(lockRecoveryKey)}</p>
                <p className="leading-relaxed text-muted-foreground">恢复密钥共 24 个字符（当前实现口径，待确认）。{IMPORT_RECOVERY_KEY_ONCE_COPY}</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={handleLockDownloadKey} className="h-9 text-xs gap-1.5 rounded-lg w-full sm:w-auto">
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />下载恢复密钥
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={handleLockPrintKey} className="h-9 text-xs rounded-lg w-full sm:w-auto">打印恢复密钥</Button>
                </div>
                <label className="flex items-start gap-2 leading-relaxed text-foreground">
                  <input
                    type="checkbox"
                    checked={lockRecoverySaved}
                    onChange={(e) => setLockRecoverySaved(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>我已下载或抄存恢复密钥</span>
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" onClick={() => handleLockSync()} disabled={!lockRecoverySaved} className="h-9 text-xs gap-1.5 rounded-lg w-full sm:w-auto">
                    <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />同步到云端金库
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={handleLockReset} className="h-9 text-xs rounded-lg w-full sm:w-auto">放弃重设口令</Button>
                </div>
              </div>
            )}
            {lockPhase === 'syncing' && (
              <p className="leading-relaxed text-muted-foreground flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />正在同步到云端金库…
              </p>
            )}
            {lockPhase === 'conflict' && lockConflict && (
              <div className="space-y-2 rounded-lg border border-pinned/25 bg-pinned/10 p-2.5 text-pinned-foreground">
                <p className="leading-relaxed font-semibold">云端导入信封已被其它设备更新</p>
                <p className="leading-relaxed">{IMPORT_VAULT_CONFLICT_COPY}</p>
                <p className="leading-relaxed">
                  云端 revision {lockConflict.revision} · {lockConflict.itemCount} 条 · 更新于 {new Date(lockConflict.updatedAt).toLocaleString()}
                  {lockConflict.conflictSnapshotId ? ` · 冲突快照 id：${lockConflict.conflictSnapshotId}` : ''}
                  {lockConflict.hint ? ` · ${lockConflict.hint}` : ''}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" onClick={() => handleLockSync(lockConflict.revision)} className="h-9 text-xs rounded-lg w-full sm:w-auto">以本机为准覆盖云端</Button>
                  <Button type="button" size="sm" variant="outline" onClick={handleLockSkip} className="h-9 text-xs rounded-lg w-full sm:w-auto">跳过加密上锁</Button>
                </div>
              </div>
            )}
            {lockPhase === 'tooLarge' && lockTooLarge && (
              <div className="space-y-2 rounded-lg border border-pinned/25 bg-pinned/10 p-2.5 text-pinned-foreground">
                <p className="leading-relaxed font-semibold">导入信封超过 512KB 上限</p>
                <p className="leading-relaxed">{IMPORT_VAULT_TOO_LARGE_COPY}</p>
                {lockTooLarge.sizeBytes !== undefined && (
                  <p className="leading-relaxed">本次信封 {lockTooLarge.sizeBytes} B，上限 {lockTooLarge.limitBytes ?? 524288} B。</p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={handleLockSkip} className="h-9 text-xs rounded-lg w-full sm:w-auto">跳过加密上锁，继续本地导入</Button>
                </div>
              </div>
            )}
            {lockPhase === 'error' && lockError && (
              <div className="space-y-2 rounded-lg border border-destructive/25 bg-destructive/15 p-2.5 text-destructive-text">
                <p className="leading-relaxed font-semibold">上锁失败：{lockError}</p>
                <div className="flex flex-wrap gap-2">
                  {lockCleared && (
                    <Button type="button" size="sm" onClick={() => handleLockSync(0)} className="h-9 text-xs rounded-lg w-full sm:w-auto">以本机为准重建</Button>
                  )}
                  <Button type="button" size="sm" variant="outline" onClick={handleLockReset} className="h-9 text-xs rounded-lg w-full sm:w-auto">重新上锁</Button>
                  <Button type="button" size="sm" variant="outline" onClick={handleLockSkip} className="h-9 text-xs rounded-lg w-full sm:w-auto">跳过加密上锁</Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="p-4 rounded-xl border border-border/80 bg-background/50 text-xs space-y-3" role="status">
        <p className="font-bold text-sm text-foreground">确认导入</p>
        <p className="leading-relaxed text-muted-foreground">
          将导入个人收藏 {confirmPlan.privateCount} 条、投稿公共库 {confirmPlan.publicCount} 条
          {confirmPlan.updatedItems.length > 0 ? `，其中 ${confirmPlan.updatedItems.length} 条为更新已存条目` : ''}
          {dedupReport ? `，${dedupReport.totalParsed - confirmPlan.totalSelected} 条将被跳过（已存在 / 重复 / 无效）` : ''}
          {publicNoCategoryItems.length > 0 ? `，其中 ${publicNoCategoryItems.length} 条缺少可挂载分类，公开投稿审核将跳过它们（见下方清单）` : ''}。
          执行开始后不可再改选择；取消只停在 chunk 边界，不回滚已写入。
        </p>
        {publicNoCategoryItems.length > 0 && (
          <div className="p-3 rounded-lg bg-pinned/10 border border-pinned/25 text-pinned-foreground space-y-2" role="alert">
            <p className="font-semibold">
              以下 {publicNoCategoryItems.length} 条缺少可挂载分类，公开投稿审核将跳过它们（未分类不可投稿）：
            </p>
            <ul className="space-y-1 max-h-40 overflow-y-auto">
              {publicNoCategoryItems.map((b) => (
                <li key={b.id} className="truncate">
                  {b.title} · <span className="font-mono">{b.url}</span> — 缺少可挂载分类
                </li>
              ))}
            </ul>
            <p className="leading-relaxed">
              确认后它们仍会进入个人收藏，但不会提交到公共库。请返回第 3 步在预览表批量改绑分类后再确认，或先只导入个人收藏。
            </p>
            <Button type="button" size="sm" variant="outline" onClick={() => setStep(3)} className="h-8 text-xs rounded-lg">
              返回第 3 步改绑分类
            </Button>
          </div>
        )}
        <p className="leading-relaxed text-muted-foreground">
          {isImportRollbackProviderAvailable() ? IMPORT_ROLLBACK_WORKSPACE_NOTICE : IMPORT_ROLLBACK_BASELINE_NOTICE}
        </p>
        {confirmPlan.totalSelected === 0 && dedupReport && (
          <p className="leading-relaxed font-semibold text-foreground">
            没有新增内容：{dedupReport.totalParsed} 条均已存在。确认后直接出全跳过汇总，不执行导入。
          </p>
        )}
        {confirmPlan.folderMoves.length > 0 && (
          <p className="leading-relaxed text-muted-foreground">其中 {confirmPlan.folderMoves.length} 条将把已存条目移到新文件夹。</p>
        )}
        {confirmPlan.titleOverrides.length > 0 && (
          <p className="leading-relaxed text-muted-foreground">其中 {confirmPlan.titleOverrides.length} 条将采用导入标题更新已存条目。</p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={handleImport} className="h-9 text-xs gap-1.5 rounded-lg w-full sm:w-auto">
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            {confirmPlan.totalSelected === 0 ? '查看汇总（没有新增内容）' : `确认导入（私有 ${confirmPlan.privateCount} / 公共 ${confirmPlan.publicCount}）`}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setStep(3)} className="h-9 text-xs rounded-lg w-full sm:w-auto">返回修改选择</Button>
        </div>
      </div>
    </>
  )
}

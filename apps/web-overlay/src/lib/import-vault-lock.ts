/**
 * `/import` Step 4「加密上锁」的纯逻辑层（commit 6）。
 *
 * 与组件的切分：这里只有纯函数与文案常量（node 里可直接单测），
 * 不碰 React / DOM / fetch；网络收发在 `navhub-api.ts` 的
 * saveImportVaultEnvelope / fetchImportVaultEnvelope，加密在
 * `@/lib/vault` 的 encryptVaultV2 / decryptVaultV2WithRecoveryKey。
 *
 * I4 标注：恢复密钥「24 字符」为待确认假设——24 比特方案已被实现否决
 * （3 字节熵太低、不可作恢复密钥），实现按 24 字符（15 字节熵、
 * 24 × 5 比特 = 120 比特）做，待 William 确认 24 字符 vs 24 比特后
 * 再定终版口径。任何文案不得把 24 字符写成已确认的用户定案。
 *
 * I5 承诺边界：本地收藏目前明文（localStorage `navhub.favorites.v1`），
 * 加密覆盖的只是「导入信封进金库、同步到云端」（与导出加密同口径），
 * 本次导入不会让本地收藏自动变加密。文案常量里只写边界，不写
 * 「导入即加密落库」「本地收藏已加密」这类拔高表述。
 */

import { generateBookmarkId } from './favorites-export-import'
import type { VaultItem } from './vault'

/** 导入信封上限：与 POST /api/vault/import-sync 服务端一致，512KB，不放宽 */
export const IMPORT_VAULT_ENVELOPE_LIMIT_BYTES = 512 * 1024

/** 单信封上限约容条数（实测密度：1000 条样本信封 382,822 B，5000 条 1,929,486 B，约 1370 条） */
export const IMPORT_VAULT_ENVELOPE_APPROX_ITEM_LIMIT = 1370

/** 口令最短长度：与收藏导出页的 6 位底线同口径（vault.ts 的 assertPassphrase 只拦空串，这里不放宽到空串） */
export const IMPORT_VAULT_LOCK_PASSPHRASE_MIN_LENGTH = 6

/** I5 承诺边界文案（Step 4 加密上锁区必显）：加密只覆盖导入信封进云端，本地收藏仍为明文 */
export const IMPORT_VAULT_LOCK_BOUNDARY_COPY =
  '加密覆盖的是本次导入的信封：加密后同步到云端金库（与导出加密同口径）。本地收藏（localStorage navhub.favorites.v1）本身仍为明文，不会因本次导入而自动变加密。'

/** 恢复密钥一次性展示文案：只在生成时全文显示，确认保存后不再全文显示 */
export const IMPORT_RECOVERY_KEY_ONCE_COPY =
  '恢复密钥只在生成时显示一次：请立即下载或抄存，确认保存后本页不再全文显示。忘口令时凭它开锁，丢了就打不开云端信封。'

/** 413 超限指引文案：单信封上限 512KB，约 1370 条 */
export const IMPORT_VAULT_TOO_LARGE_COPY =
  '导入信封超过 512KB 上限（单信封约容 1370 条）：请减少本次导入的个人收藏条数后分批上锁，或先在本地完成导入再分批加密同步；上限与现有金库一致，本次不放宽。'

/** 409 冲突处理入口文案：凭回执里的 current.envelope 合并、凭 conflictSnapshotId 恢复 */
export const IMPORT_VAULT_CONFLICT_COPY =
  '云端导入信封已被其它设备更新：请先拉取云端信封解密比对、合并后再以云端 revision 重推；冲突发生时的云端信封已存服务端快照，可凭快照 id 恢复。'

/** 冻结清单里的个人收藏条目 → VaultItem（进信封的明文形态） */
export interface ImportVaultLockItem {
  title: string
  url: string
  folder?: string
  description?: string
  tags: string[]
}

/**
 * 私条 → VaultItem：id 由 URL 指纹派生（与本地收藏 siteId 同口径），
 * folder 进 category（金库格式里它是“分组”语义），tags 原样进 tags。
 * 公共投稿条目不进信封（公开内容无需加密上锁），调用方只传私条。
 */
export function buildImportVaultItems(
  items: ReadonlyArray<ImportVaultLockItem>,
  now: number = Date.now(),
): VaultItem[] {
  return items.map((item) => ({
    id: generateBookmarkId(item.url),
    title: item.title,
    url: item.url,
    description: item.description,
    category: item.folder,
    tags: [...item.tags],
    createdAt: now,
  }))
}

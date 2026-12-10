import type { Repository } from "../repository.ts";
import { randomUUID } from "node:crypto";
import { USER_DATA_DOMAINS, type UserDataDomain } from "../data-inventory.ts";
import { pluginOwnerKey } from "./plugins.ts";
import {
  compactOperationLogs,
  mergeOperationLogs,
  reduceOperationsToState,
  type CRDTOperation,
} from "@navhub/core";

// 转义 LIKE 前缀里的反斜杠 / % / 下划线
function escapeLikePrefix(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => "\\" + ch);
}

/**
 * 身份合并与用户中心聚合。
 *
 * 背景：匿名用户（anonId）与登录用户（userId）是两套身份，所有用户数据都按
 * 身份字符串归属。登录后必须把匿名数据并入 canonical userId，否则换设备/
 * 换浏览器就是一份空数据（见 docs 用户中心方案）。
 *
 * 设计约束：
 *  - 合并必须幂等：同一 source/target 只执行一次，重复调用返回首次统计；
 *  - 全部在一个事务里完成，失败不留半合并状态；
 *  - 合并后写 identity_aliases，旧 anonId 仍能解析到新身份（旧标签页不丢数据）；
 *  - E2EE 金库**不做服务端合并**（服务端没有明文），返回 vaultNeedsChoice 由前端引导；
 *  - 合并从不凭源墓碑删除目标数据（删除意图只在同身份内传播，跨身份合并以
 *    「活数据汇合」为准，墓碑 LWW 只决定活行是否复活）。
 *
 * P1-3 清单驱动：merge 策略声明在 data-inventory.ts。move / dedupe-lww /
 * drop 三类由本文件通用搬迁器执行；custom 类在下方逐域手写且必须登记在
 * MERGE_CUSTOM_DOMAIN_IDS（契约测试交叉核对，防「声明了没实现」）。
 * 此前手写清单漏搬 8 张匿名可写表、冲突丢 favorites.tags、plugin_installs
 * 两路径丢 disabled_at、reviews 重建 UUID 使 votes/reports 悬空——都是
 * 靠人记清单的事故，清单驱动后新增表未声明策略即测试红。
 */

export interface IdentityMergeStats {
  favoritesMoved: number;
  favoritesSkipped: number;
  /** 考试关注搬迁行数（U-379）：源身份的活关注行并入目标身份的行数 */
  examFollowsMoved: number;
  examFollowsSkipped: number;
  foldersMoved: number;
  searchesMoved: number;
  eventsMoved: number;
  pluginsMoved: number;
  starsMoved: number;
  reviewsMoved: number;
  llmConfigMoved: boolean;
  settingsMoved: boolean;
  workspacesMoved: boolean;
  vaultNeedsChoice: boolean;
  /** P1-3 补齐域的搬迁计数 */
  watchEntriesMoved: number;
  watchEntriesSkipped: number;
  customSitesMoved: number;
  wantedSearchesMoved: number;
  wantedSearchesSkipped: number;
  publicPagesMoved: number;
  sceneSubmissionsMoved: number;
  sceneFavoritesMoved: number;
  syncStatesMoved: number;
  dramaCheckStatesMoved: number;
  snapshotsMoved: number;
  snapshotSharesMoved: number;
  sitePricesMoved: number;
  /** 源身份投出的有用票改归属到目标的行数（去重后） */
  helpfulVotesMoved: number;
  authorProfileMoved: boolean;
}

export interface IdentityMergeResult extends IdentityMergeStats {
  source: string;
  target: string;
  alreadyMerged: boolean;
}

/**
 * merge=custom 的已实现域清单（与 data-inventory.ts 声明交叉核对）。
 * 新增 custom 域必须在此登记并实现，契约测试会拦下「声明未实现」。
 */
export const MERGE_CUSTOM_DOMAIN_IDS: readonly string[] = [
  "favorites",
  "wantedSearches",
  "profile",
  "llmConfig",
  "settings",
  "pluginReviews",
  "pluginReviewHelpfulVotes",
  "pluginReviewReports",
  "pluginReports",
  "pluginInstalls",
  "pluginStars",
  "pluginAuthorProfile",
  "vault",
  "importVault",
  "crdt",
  "workspaces",
  "identityAliases",
  "identityMerges",
  "userRow",
];

export interface UserCenterOverview {
  identity: string;
  user: { id: string; username: string; email: string | null; avatar: string | null; source: string } | null;
  counts: {
    favorites: number;
    folders: number;
    searches: number;
    activePluginInstalls: number;
    pluginStars: number;
    authoredPlugins: number;
    recentEvents: number;
  };
  profile: { exists: boolean; updatedAt: number | null };
  vault: { exists: boolean; version: number | null; updatedAt: number | null };
  llmConfig: { exists: boolean };
  aliases: string[];
}

const MERGE_LOOKBACK = 5;

/** 解析身份别名（合并后的旧 anonId 会指向 canonical id）。最多跟随 5 跳，防环。 */
export async function resolveIdentity(repo: Repository, identity: string): Promise<string> {
  let current = identity;
  for (let i = 0; i < MERGE_LOOKBACK; i++) {
    const rows = await repo.raw("SELECT canonical FROM identity_aliases WHERE alias = ? LIMIT 1", [current]);
    const next = rows[0] ? String(rows[0].canonical) : "";
    if (!next || next === current) return current;
    current = next;
  }
  return current;
}

// 解析身份合并统计 JSON：非法 JSON 或非字符串返回 null
function parseStats(raw: unknown): IdentityMergeStats | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as Partial<IdentityMergeStats>;
    const num = (v: unknown): number => Number(v ?? 0);
    return {
      favoritesMoved: num(parsed.favoritesMoved),
      favoritesSkipped: num(parsed.favoritesSkipped),
      examFollowsMoved: num(parsed.examFollowsMoved),
      examFollowsSkipped: num(parsed.examFollowsSkipped),
      foldersMoved: num(parsed.foldersMoved),
      searchesMoved: num(parsed.searchesMoved),
      eventsMoved: num(parsed.eventsMoved),
      pluginsMoved: num(parsed.pluginsMoved),
      starsMoved: num(parsed.starsMoved),
      reviewsMoved: num(parsed.reviewsMoved),
      llmConfigMoved: Boolean(parsed.llmConfigMoved),
      settingsMoved: Boolean(parsed.settingsMoved),
      workspacesMoved: Boolean(parsed.workspacesMoved),
      vaultNeedsChoice: Boolean(parsed.vaultNeedsChoice),
      watchEntriesMoved: num(parsed.watchEntriesMoved),
      watchEntriesSkipped: num(parsed.watchEntriesSkipped),
      customSitesMoved: num(parsed.customSitesMoved),
      wantedSearchesMoved: num(parsed.wantedSearchesMoved),
      wantedSearchesSkipped: num(parsed.wantedSearchesSkipped),
      publicPagesMoved: num(parsed.publicPagesMoved),
      sceneSubmissionsMoved: num(parsed.sceneSubmissionsMoved),
      sceneFavoritesMoved: num(parsed.sceneFavoritesMoved),
      syncStatesMoved: num(parsed.syncStatesMoved),
      dramaCheckStatesMoved: num(parsed.dramaCheckStatesMoved),
      snapshotsMoved: num(parsed.snapshotsMoved),
      snapshotSharesMoved: num(parsed.snapshotSharesMoved),
      sitePricesMoved: num(parsed.sitePricesMoved),
      helpfulVotesMoved: num(parsed.helpfulVotesMoved),
      authorProfileMoved: Boolean(parsed.authorProfileMoved),
    };
  } catch {
    return null;
  }
}

// 查某对身份是否已有合并记录；无记录或统计非法返回 null
async function findMerge(repo: Repository, source: string, target: string): Promise<IdentityMergeResult | null> {
  const rows = await repo.raw(
    "SELECT status, stats FROM identity_merges WHERE source = ? AND target = ? LIMIT 1",
    [source, target],
  );
  const row = rows[0];
  if (!row) return null;
  const stats = parseStats(row.stats);
  if (!stats) return null;
  return { ...stats, source, target, alreadyMerged: true };
}

/* ---------------- 通用搬迁器（清单驱动） ----------------
 * 表名/列名全部来自 data-inventory.ts 的冻结常量（不是用户输入），
 * 与 deleteUserData 通用删除循环同理不构成 SQL 注入面；标识符加双引号
 * 兼容 PG 的保留字表名（如 better-auth 的 "user"）。
 */

interface DomainMoveResult {
  moved: number;
  skipped: number;
}

// move：直接改归属
async function moveDomain(repo: Repository, domain: UserDataDomain, source: string, target: string): Promise<DomainMoveResult> {
  const col = domain.ownerColumns[0]!;
  const moved = await repo.runCount(`UPDATE "${domain.table}" SET "${col}" = ? WHERE "${col}" = ?`, [target, source]);
  return { moved, skipped: 0 };
}

// drop：源行删除不迁移（凭据/会话/令牌绝不跨身份迁移）
async function dropDomain(repo: Repository, domain: UserDataDomain, source: string): Promise<DomainMoveResult> {
  const col = domain.ownerColumns[0]!;
  const dropped = await repo.runCount(`DELETE FROM "${domain.table}" WHERE "${col}" = ?`, [source]);
  return { moved: 0, skipped: dropped };
}

// dedupe-lww：按去重键与目标行冲突时以 updatedAtColumn 决胜负。
// 源墓碑不搬迁（合并从不凭源墓碑删目标数据）；源行最后统一删除，不留孤儿。
async function dedupeLwwDomain(
  repo: Repository,
  domain: UserDataDomain,
  source: string,
  target: string,
): Promise<DomainMoveResult> {
  const col = domain.ownerColumns[0]!;
  const keys = domain.merge.dedupeKeys ?? [];
  const updCol = domain.merge.updatedAtColumn!;
  const tombCol = domain.merge.tombstoneColumn;
  const keyWhere = keys.map((k) => `"${k}" = ?`).join(" AND ");
  const rows = await repo.raw(`SELECT * FROM "${domain.table}" WHERE "${col}" = ?`, [source]);
  let moved = 0;
  let skipped = 0;
  for (const row of rows) {
    if (tombCol && row[tombCol] != null) {
      skipped++;
      continue;
    }
    const keyParams = keys.map((k) => row[k]);
    const targetRow = (
      await repo.raw(`SELECT * FROM "${domain.table}" WHERE "${col}" = ? AND ${keyWhere} LIMIT 1`, [
        target,
        ...keyParams,
      ])
    )[0];
    if (!targetRow) {
      await repo.run(`UPDATE "${domain.table}" SET "${col}" = ? WHERE "${col}" = ? AND ${keyWhere}`, [
        target,
        source,
        ...keyParams,
      ]);
      moved++;
    } else if (Number(row[updCol] ?? 0) > Number(targetRow[updCol] ?? 0)) {
      // 源行更新：全字段覆盖目标行（归属列、去重键、id 除外；id 不被外部
      // 引用，保留目标 id 更稳），墓碑列随源活行清零（复活语义与考试域一致）
      const cols = Object.keys(row).filter((c) => c !== col && c !== "id" && !keys.includes(c));
      const sets = cols.map((c) => `"${c}" = ?`).join(", ");
      await repo.run(`UPDATE "${domain.table}" SET ${sets} WHERE "${col}" = ? AND ${keyWhere}`, [
        ...cols.map((c) => row[c]),
        target,
        ...keyParams,
      ]);
      moved++;
    } else {
      skipped++;
    }
  }
  await repo.run(`DELETE FROM "${domain.table}" WHERE "${col}" = ?`, [source]);
  return { moved, skipped };
}

// 通用搬迁结果落到统计字段（无对应统计字段的域只搬不计数）
function assignGenericStats(stats: IdentityMergeStats, domainId: string, result: DomainMoveResult): void {
  switch (domainId) {
    case "favoriteFolders":
      stats.foldersMoved = result.moved;
      break;
    case "searchHistory":
      stats.searchesMoved = result.moved;
      break;
    case "events":
      stats.eventsMoved = result.moved;
      break;
    case "customSites":
      stats.customSitesMoved = result.moved;
      break;
    case "publicPages":
      stats.publicPagesMoved = result.moved;
      break;
    case "sceneSubmissions":
      stats.sceneSubmissionsMoved = result.moved;
      break;
    case "sceneFavorites":
      stats.sceneFavoritesMoved = result.moved;
      break;
    case "comparisonSnapshots":
      stats.snapshotsMoved = result.moved;
      break;
    case "comparisonSnapshotShares":
      stats.snapshotSharesMoved = result.moved;
      break;
    case "sitePrices":
      stats.sitePricesMoved = result.moved;
      break;
    case "watchEntries":
      stats.watchEntriesMoved = result.moved;
      stats.watchEntriesSkipped = result.skipped;
      break;
    case "examFollows":
      stats.examFollowsMoved = result.moved;
      stats.examFollowsSkipped = result.skipped;
      break;
    case "userSyncState":
      stats.syncStatesMoved = result.moved;
      break;
    case "dramaCheckStates":
      stats.dramaCheckStatesMoved = result.moved;
      break;
    default:
      break;
  }
}

/**
 * 合并匿名身份到登录身份。幂等；source === target 时抛错（调用方应先 resolve）。
 */
export async function mergeIdentity(
  repo: Repository,
  source: string,
  target: string,
): Promise<IdentityMergeResult> {
  if (!source || !target) throw new Error("合并身份缺少 source 或 target");
  if (source === target) throw new Error("source 与 target 相同，无需合并");

  const previous = await findMerge(repo, source, target);
  if (previous) return previous;

  return repo.withTransaction(async () => {
    // 事务内再查一次：并发双击时后到的事务直接返回已有结果
    const again = await findMerge(repo, source, target);
    if (again) return again;

    const stats: IdentityMergeStats = {
      favoritesMoved: 0,
      favoritesSkipped: 0,
      examFollowsMoved: 0,
      examFollowsSkipped: 0,
      foldersMoved: 0,
      searchesMoved: 0,
      eventsMoved: 0,
      pluginsMoved: 0,
      starsMoved: 0,
      reviewsMoved: 0,
      llmConfigMoved: false,
      settingsMoved: false,
      workspacesMoved: false,
      vaultNeedsChoice: false,
      watchEntriesMoved: 0,
      watchEntriesSkipped: 0,
      customSitesMoved: 0,
      wantedSearchesMoved: 0,
      wantedSearchesSkipped: 0,
      publicPagesMoved: 0,
      sceneSubmissionsMoved: 0,
      sceneFavoritesMoved: 0,
      syncStatesMoved: 0,
      dramaCheckStatesMoved: 0,
      snapshotsMoved: 0,
      snapshotSharesMoved: 0,
      sitePricesMoved: 0,
      helpfulVotesMoved: 0,
      authorProfileMoved: false,
    };

    // 0) 通用搬迁器：清单里 move / dedupe-lww / drop 三类域按声明执行
    //    （收藏夹、历史、事件、通知、投稿归属、追剧、考试、自定义站点、
    //    公开页、场景投稿/收藏、同步水位、检查状态、快照/分享/价格、
    //    用量与预留，以及凭据类 drop 域）。custom 域在下方逐域处理。
    for (const domain of USER_DATA_DOMAINS) {
      if (domain.merge.mode === "move") {
        assignGenericStats(stats, domain.id, await moveDomain(repo, domain, source, target));
      } else if (domain.merge.mode === "dedupe-lww") {
        assignGenericStats(stats, domain.id, await dedupeLwwDomain(repo, domain, source, target));
      } else if (domain.merge.mode === "drop") {
        await dropDomain(repo, domain, source);
      }
    }

    // 1) 收藏（custom）：按 (user_id, site_id) 冲突时以 updated_at 决胜负
    //    （与考试域同口径）。源胜则 note/tags/folder 全带（旧实现 INSERT 不带
    //    tags 且冲突 DO NOTHING，源行字段全丢——P1-3 修复）；目标墓碑与源活行
    //    同 LWW：源更新则复活，墓碑更新则保持删除。源墓碑不搬迁：它只是
    //    「删除」的同步信号，合并从不凭它删目标数据。created_at 取两行较早者
    //    （「何时收藏的」以第一次为准）。源行最后统一删除。
    const favorites = await repo.raw("SELECT * FROM favorites WHERE user_id = ? AND deleted_at IS NULL", [source]);
    for (const row of favorites) {
      const targetRow = (
        await repo.raw("SELECT * FROM favorites WHERE user_id = ? AND site_id = ? LIMIT 1", [
          target,
          String(row.site_id),
        ])
      )[0];
      if (!targetRow) {
        await repo.run(
          `INSERT INTO favorites (id, user_id, site_id, folder_id, note, tags, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?)`,
          [
            randomUUID(),
            target,
            String(row.site_id),
            row.folder_id ?? null,
            row.note ?? null,
            row.tags ?? null,
            Number(row.created_at ?? Date.now()),
            Number(row.updated_at ?? row.created_at ?? Date.now()),
          ],
        );
        stats.favoritesMoved++;
      } else if (Number(row.updated_at ?? 0) > Number(targetRow.updated_at ?? 0)) {
        await repo.run(
          "UPDATE favorites SET folder_id = ?, note = ?, tags = ?, created_at = ?, updated_at = ?, deleted_at = NULL WHERE user_id = ? AND site_id = ?",
          [
            row.folder_id ?? null,
            row.note ?? null,
            row.tags ?? null,
            Math.min(Number(targetRow.created_at ?? row.created_at ?? Date.now()), Number(row.created_at ?? Date.now())),
            Number(row.updated_at ?? Date.now()),
            target,
            String(row.site_id),
          ],
        );
        stats.favoritesMoved++;
      } else {
        stats.favoritesSkipped++;
      }
    }
    await repo.run("DELETE FROM favorites WHERE user_id = ?", [source]);

    // 1.5) 待找（custom）：(identity, query) 去重；状态更「靠后」者胜——
    //      已通知（notified）的待找是已兑现的承诺，合并时不能退回 open。
    const wantedRows = await repo.raw("SELECT * FROM wanted_searches WHERE identity = ?", [source]);
    for (const row of wantedRows) {
      const targetRow = (
        await repo.raw("SELECT * FROM wanted_searches WHERE identity = ? AND query = ? LIMIT 1", [
          target,
          String(row.query),
        ])
      )[0];
      if (!targetRow) {
        await repo.run("UPDATE wanted_searches SET identity = ? WHERE id = ?", [target, String(row.id)]);
        stats.wantedSearchesMoved++;
      } else if (String(row.status) === "notified" && String(targetRow.status) !== "notified") {
        await repo.run(
          "UPDATE wanted_searches SET status = ?, notified_site_id = ?, notified_at = ?, corrected_query = ? WHERE id = ?",
          [
            "notified",
            row.notified_site_id ?? null,
            row.notified_at ?? null,
            targetRow.corrected_query ?? row.corrected_query ?? null,
            String(targetRow.id),
          ],
        );
        stats.wantedSearchesMoved++;
      } else {
        stats.wantedSearchesSkipped++;
      }
    }
    await repo.run("DELETE FROM wanted_searches WHERE identity = ?", [source]);

    // 2) 画像（custom）：源画像删除；目标画像保留，后续用合并后的事件刷新
    await repo.run("DELETE FROM user_profiles WHERE user_id = ?", [source]);

    // 3) 个人 AI 配置（custom）：目标已有则保留目标的，否则接管源的
    const targetLlm = await repo.raw("SELECT 1 AS ok FROM user_llm_configs WHERE identity = ? LIMIT 1", [target]);
    if (targetLlm[0]) {
      await repo.run("DELETE FROM user_llm_configs WHERE identity = ?", [source]);
    } else {
      stats.llmConfigMoved = (await repo.runCount(
        "UPDATE user_llm_configs SET identity = ? WHERE identity = ?",
        [target, source],
      )) > 0;
    }

    // 3.5) 个人设置（custom）：目标没有就接管；两边都有时保留目标、只把
    //      favoriteSignalCutoff 取更晚的值（保守：不把源账号已忽略的收藏信号
    //      重新算进来），并合并扩展偏好（目标优先）。
    //      源行必须删除，否则别名已指向 target，这行永远读不到，成为孤儿。
    const sourceSettings = await repo.raw(
      "SELECT favorite_signal_cutoff, preferences_json FROM user_settings WHERE identity = ? LIMIT 1",
      [source],
    );
    if (sourceSettings[0]) {
      const targetSettings = await repo.raw(
        "SELECT favorite_signal_cutoff, preferences_json FROM user_settings WHERE identity = ? LIMIT 1",
        [target],
      );
      if (!targetSettings[0]) {
        await repo.run("UPDATE user_settings SET identity = ? WHERE identity = ?", [target, source]);
      } else {
        const mergedCutoff = Math.max(
          Number(targetSettings[0].favorite_signal_cutoff) || 0,
          Number(sourceSettings[0].favorite_signal_cutoff) || 0,
        );
        let sourcePrefs: Record<string, unknown> = {};
        let targetPrefs: Record<string, unknown> = {};
        try {
          sourcePrefs = JSON.parse(String(sourceSettings[0].preferences_json ?? "{}"));
        } catch {
          sourcePrefs = {};
        }
        try {
          targetPrefs = JSON.parse(String(targetSettings[0].preferences_json ?? "{}"));
        } catch {
          targetPrefs = {};
        }
        const mergedPrefsJson = JSON.stringify({ ...sourcePrefs, ...targetPrefs });
        await repo.run(
          "UPDATE user_settings SET favorite_signal_cutoff = ?, preferences_json = ? WHERE identity = ?",
          [mergedCutoff, mergedPrefsJson, target],
        );
        await repo.run("DELETE FROM user_settings WHERE identity = ?", [source]);
      }
      stats.settingsMoved = true;
    }

    // 4) 工作空间（custom）：同时覆盖专用表 user_workspace_blobs（workspaces:<id>
    //    与 ws_members:<id>:*）及旧表 user_vault_sync 中的历史残留记录。
    //    目标没有才接管，避免孤儿数据丢失。
    const sourceWsBlob = await repo.raw(
      "SELECT payload FROM user_workspace_blobs WHERE user_id = ? LIMIT 1",
      ["workspaces:" + source],
    );
    if (sourceWsBlob[0]) {
      const targetKey = "workspaces:" + target;
      const targetWsBlob = await repo.raw(
        "SELECT 1 AS ok FROM user_workspace_blobs WHERE user_id = ? LIMIT 1",
        [targetKey],
      );
      if (!targetWsBlob[0]) {
        await repo.run("UPDATE user_workspace_blobs SET user_id = ? WHERE user_id = ?", [
          targetKey,
          "workspaces:" + source,
        ]);
      } else {
        await repo.run("DELETE FROM user_workspace_blobs WHERE user_id = ?", ["workspaces:" + source]);
      }
      stats.workspacesMoved = true;
    }

    const sourceMemberBlobs = await repo.raw(
      "SELECT user_id, payload, updated_at FROM user_workspace_blobs WHERE user_id LIKE ? ESCAPE '\\'",
      [escapeLikePrefix("ws_members:" + source + ":") + "%"],
    );
    const memberPrefix = "ws_members:" + source + ":";
    for (const mRow of sourceMemberBlobs) {
      const oldKey = String(mRow.user_id);
      const wsId = oldKey.slice(memberPrefix.length);
      const newKey = "ws_members:" + target + ":" + wsId;
      const existsTargetMember = await repo.raw(
        "SELECT 1 AS ok FROM user_workspace_blobs WHERE user_id = ? LIMIT 1",
        [newKey],
      );
      if (!existsTargetMember[0]) {
        await repo.run("UPDATE user_workspace_blobs SET user_id = ? WHERE user_id = ?", [newKey, oldKey]);
      } else {
        await repo.run("DELETE FROM user_workspace_blobs WHERE user_id = ?", [oldKey]);
      }
      stats.workspacesMoved = true;
    }

    const sourceWorkspaces = await repo.raw(
      "SELECT payload FROM user_vault_sync WHERE user_id = ? LIMIT 1",
      ["workspaces:" + source],
    );
    if (sourceWorkspaces[0]) {
      const targetKey = "workspaces:" + target;
      const targetWorkspaces = await repo.raw(
        "SELECT 1 AS ok FROM user_vault_sync WHERE user_id = ? LIMIT 1",
        [targetKey],
      );
      if (!targetWorkspaces[0]) {
        await repo.run("UPDATE user_vault_sync SET user_id = ? WHERE user_id = ?", [
          targetKey,
          "workspaces:" + source,
        ]);
      } else {
        await repo.run("DELETE FROM user_vault_sync WHERE user_id = ?", ["workspaces:" + source]);
      }
      stats.workspacesMoved = true;
    }

    // 4.5) CRDT 排版编辑日志（custom）：目标未有时直接迁入，避免登录后匿名自定义分类丢失
    const sourceCrdt = await repo.raw(
      "SELECT payload FROM user_vault_sync WHERE user_id = ? LIMIT 1",
      ["crdt:" + source],
    );
    if (sourceCrdt[0]) {
      const targetCrdt = await repo.raw(
        "SELECT payload, version FROM user_vault_sync WHERE user_id = ? LIMIT 1",
        ["crdt:" + target],
      );
      if (!targetCrdt[0]) {
        await repo.run("UPDATE user_vault_sync SET user_id = ? WHERE user_id = ?", [
          "crdt:" + target,
          "crdt:" + source,
        ]);
      } else {
        try {
          const srcParsed = JSON.parse(String(sourceCrdt[0].payload ?? "{}")) as { operations?: CRDTOperation[] };
          const tgtParsed = JSON.parse(String(targetCrdt[0].payload ?? "{}")) as { operations?: CRDTOperation[] };
          const srcOps = Array.isArray(srcParsed.operations) ? srcParsed.operations : [];
          const tgtOps = Array.isArray(tgtParsed.operations) ? tgtParsed.operations : [];
          if (srcOps.length > 0) {
            const merged = mergeOperationLogs(tgtOps, srcOps);
            const finalOps = merged.length > 100 ? compactOperationLogs(merged) : merged;
            const reduced = reduceOperationsToState(finalOps);
            const nextPayload = JSON.stringify({
              version: 1,
              operations: finalOps,
              state: reduced,
              updatedAt: Date.now(),
            });
            await repo.run(
              "UPDATE user_vault_sync SET payload = ?, version = version + 1, updated_at = ? WHERE user_id = ?",
              [nextPayload, Date.now(), "crdt:" + target],
            );
          }
        } catch {
          // 损坏 JSON 不阻断合并事务
        }
        await repo.run("DELETE FROM user_vault_sync WHERE user_id = ?", ["crdt:" + source]);
      }
    }

    // 5) E2EE 金库（custom）：服务端无明文，无法合并；保留源密文并交由前端二选一
    const sourceVault = await repo.raw("SELECT 1 AS ok FROM user_vault_sync WHERE user_id = ? LIMIT 1", [source]);
    stats.vaultNeedsChoice = Boolean(sourceVault[0]);

    // 5b) 导入 E2EE 信封（custom）：user_id 主键单行槽位，直接 move 会在双有行时
    //     撞主键。写入路由登录专属且落 canonical，匿名源行通常不存在；有行则：
    //     目标无行 → 整行改归属（墓碑行一并搬，保 revision 连续性供客户端识别删除）；
    //     双有行 → 按 updated_at LWW（同刻目标胜），胜者成为目标行且 revision
    //     递增信号更新，败者的活信封转存冲突快照供恢复（与同步冲突同一恢复通道），
    //     源墓碑不凭墓碑删目标活行（删除意图只在同身份内传播，与合并总原则一致）。
    const srcImportVault = (
      await repo.raw("SELECT * FROM user_import_vault_sync WHERE user_id = ? LIMIT 1", [source])
    )[0];
    if (srcImportVault) {
      const tgtImportVault = (
        await repo.raw("SELECT * FROM user_import_vault_sync WHERE user_id = ? LIMIT 1", [target])
      )[0];
      if (!tgtImportVault) {
        await repo.run("UPDATE user_import_vault_sync SET user_id = ? WHERE user_id = ?", [target, source]);
      } else {
        const srcLive = srcImportVault.deleted_at == null;
        const tgtLive = tgtImportVault.deleted_at == null;
        const srcWins = srcLive && Number(srcImportVault.updated_at ?? 0) > Number(tgtImportVault.updated_at ?? 0);
        const loser = srcWins ? tgtImportVault : srcImportVault;
        const loserLive = srcWins ? tgtLive : srcLive;
        if (loserLive) {
          await repo.run(
            "INSERT INTO user_import_vault_conflict_snapshots (id, user_id, envelope, revision, created_at) VALUES (?,?,?,?,?)",
            [randomUUID(), target, String(loser.envelope), Number(loser.revision ?? 1), Date.now()],
          );
        }
        if (srcWins) {
          await repo.run(
            "UPDATE user_import_vault_sync SET envelope = ?, envelope_version = ?, revision = revision + 1, updated_at = ?, deleted_at = NULL WHERE user_id = ?",
            [String(srcImportVault.envelope), Number(srcImportVault.envelope_version ?? 2), Date.now(), target],
          );
        }
        await repo.run("DELETE FROM user_import_vault_sync WHERE user_id = ?", [source]);
      }
    }

    // 6) 插件安装（custom）：按复合主键去重，并精确维护 plugins.install_count 守恒：
    //    - 源身份当初安装时已对 plugins 表执行过 +1；
    //    - 目标尚无记录：直接迁入（含 disabled_at），源行删除，活跃总数不变；
    //    - 源活跃、目标曾卸载：恢复目标为活跃并带源的 disabled_at（源当时
    //      已停用则恢复后仍停用——旧实现两条路径都把停用洗成启用，P1-3 修复）；
    //    - 双活跃：两份合并为一份，install_count 减 1；停用状态取「停用胜」
    //      （任一身份停用过即停用，停用是保护性状态；双停用取较晚的停用时刻）；
    //    - 源已卸载、目标活跃：源卸载不传播（合并从不删目标数据）。
    const installs = await repo.raw("SELECT * FROM plugin_installs WHERE identity = ?", [source]);
    for (const row of installs) {
      const changes = await repo.runCount(
        `INSERT INTO plugin_installs (plugin_id, identity, version, meta, installed_at, removed_at, disabled_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT (plugin_id, identity) DO NOTHING`,
        [row.plugin_id, target, row.version, row.meta ?? null, row.installed_at, row.removed_at ?? null, row.disabled_at ?? null],
      );
      if (changes > 0) {
        stats.pluginsMoved++;
      } else if (row.removed_at == null) {
        const targetInstall = (
          await repo.raw(
            "SELECT removed_at, disabled_at FROM plugin_installs WHERE plugin_id = ? AND identity = ? LIMIT 1",
            [row.plugin_id, target],
          )
        )[0];
        if (targetInstall && targetInstall.removed_at != null) {
          await repo.run(
            "UPDATE plugin_installs SET version = ?, meta = ?, installed_at = ?, removed_at = NULL, disabled_at = ? WHERE plugin_id = ? AND identity = ?",
            [row.version, row.meta ?? null, row.installed_at, row.disabled_at ?? null, row.plugin_id, target],
          );
          stats.pluginsMoved++;
        } else {
          await repo.run(
            "UPDATE plugins SET install_count = CASE WHEN install_count > 0 THEN install_count - 1 ELSE 0 END WHERE id = ?",
            [row.plugin_id],
          );
          const srcDisabled = row.disabled_at == null ? null : Number(row.disabled_at);
          const tgtDisabled =
            targetInstall?.disabled_at == null ? null : Number(targetInstall.disabled_at);
          const mergedDisabled =
            srcDisabled == null ? tgtDisabled : tgtDisabled == null ? srcDisabled : Math.max(srcDisabled, tgtDisabled);
          if (mergedDisabled !== tgtDisabled) {
            await repo.run("UPDATE plugin_installs SET disabled_at = ? WHERE plugin_id = ? AND identity = ?", [
              mergedDisabled,
              row.plugin_id,
              target,
            ]);
          }
        }
      }
    }
    await repo.run("DELETE FROM plugin_installs WHERE identity = ?", [source]);

    // 6.5) 插件星标（custom）：复合主键去重 + star_count 守恒（同安装口径）
    const stars = await repo.raw("SELECT * FROM plugin_stars WHERE identity = ?", [source]);
    for (const row of stars) {
      const changes = await repo.runCount(
        `INSERT INTO plugin_stars (plugin_id, identity, created_at)
         VALUES (?,?,?)
         ON CONFLICT (plugin_id, identity) DO NOTHING`,
        [row.plugin_id, target, row.created_at],
      );
      if (changes > 0) {
        stats.starsMoved++;
      } else {
        await repo.run(
          "UPDATE plugins SET star_count = CASE WHEN star_count > 0 THEN star_count - 1 ELSE 0 END WHERE id = ?",
          [row.plugin_id],
        );
      }
    }
    await repo.run("DELETE FROM plugin_stars WHERE identity = ?", [source]);

    // 7) 插件评价 + 有用票 + 评价举报（custom，P1-3 保真修复）：
    //    - 评价保原 id 迁入（旧实现 randomUUID 重建 id，使 votes/reports 的
    //      review_id 引用悬空、helpful_count 归零）；
    //    - 目标已有同插件评价时保留目标评价，源评价的票与举报改指目标 id，
    //      目标评价无作者回复而源评价有时把作者回复带过去（作者回复的是
    //      源评价文本，目标评价无回复时保留互动不丢）；
    //    - 源身份投出的票/举报改归属到目标并去重；
    //    - helpful_count / report_count 按票行/举报行重算（自愈，不靠增减算术）。
    const reviewIdMap = new Map<string, string>();
    const touchedReviewIds = new Set<string>();
    const reviews = await repo.raw("SELECT * FROM plugin_reviews WHERE identity = ?", [source]);
    for (const row of reviews) {
      const sourceReviewId = String(row.id);
      const targetReview = (
        await repo.raw("SELECT id, author_reply FROM plugin_reviews WHERE plugin_id = ? AND identity = ? LIMIT 1", [
          row.plugin_id,
          target,
        ])
      )[0];
      if (!targetReview) {
        // 直接改归属：id 与全部字段（author_reply / helpful_count 等）原样保留，
        // votes/reports 的 review_id 引用不断
        await repo.run("UPDATE plugin_reviews SET identity = ? WHERE id = ?", [target, sourceReviewId]);
        reviewIdMap.set(sourceReviewId, sourceReviewId);
        touchedReviewIds.add(sourceReviewId);
        stats.reviewsMoved++;
      } else {
        const targetReviewId = String(targetReview.id);
        reviewIdMap.set(sourceReviewId, targetReviewId);
        touchedReviewIds.add(targetReviewId);
        if (targetReview.author_reply == null && row.author_reply != null) {
          await repo.run("UPDATE plugin_reviews SET author_reply = ?, author_replied_at = ? WHERE id = ?", [
            row.author_reply,
            row.author_replied_at ?? null,
            targetReviewId,
          ]);
        }
      }
    }
    await repo.run("DELETE FROM plugin_reviews WHERE identity = ?", [source]);

    // 指向被合并评价的票/举报改指存活评价 id（保 id 的评价无需改指）
    for (const [oldId, newId] of reviewIdMap) {
      if (oldId === newId) continue;
      const remapVotes = await repo.raw(
        "SELECT identity, created_at FROM plugin_review_helpful_votes WHERE review_id = ?",
        [oldId],
      );
      for (const v of remapVotes) {
        await repo.run(
          "INSERT INTO plugin_review_helpful_votes (review_id, identity, created_at) VALUES (?,?,?) ON CONFLICT (review_id, identity) DO NOTHING",
          [newId, v.identity, v.created_at],
        );
      }
      await repo.run("DELETE FROM plugin_review_helpful_votes WHERE review_id = ?", [oldId]);
      const remapReports = await repo.raw(
        "SELECT identity, ip, reason, created_at FROM plugin_review_reports WHERE review_id = ?",
        [oldId],
      );
      for (const r of remapReports) {
        await repo.run(
          "INSERT INTO plugin_review_reports (review_id, identity, ip, reason, created_at) VALUES (?,?,?,?,?) ON CONFLICT (review_id, identity) DO NOTHING",
          [newId, r.identity, r.ip ?? null, r.reason ?? "", r.created_at],
        );
      }
      await repo.run("DELETE FROM plugin_review_reports WHERE review_id = ?", [oldId]);
    }

    // 源身份投出的票改归属（与目标已有票去重，防合并后重复投票）
    const sourceVotes = await repo.raw(
      "SELECT review_id, created_at FROM plugin_review_helpful_votes WHERE identity = ?",
      [source],
    );
    for (const v of sourceVotes) {
      const changes = await repo.runCount(
        "INSERT INTO plugin_review_helpful_votes (review_id, identity, created_at) VALUES (?,?,?) ON CONFLICT (review_id, identity) DO NOTHING",
        [v.review_id, target, v.created_at],
      );
      if (changes > 0) stats.helpfulVotesMoved++;
      touchedReviewIds.add(String(v.review_id));
    }
    await repo.run("DELETE FROM plugin_review_helpful_votes WHERE identity = ?", [source]);

    // 源身份的评价举报改归属去重
    const sourceReviewReports = await repo.raw(
      "SELECT review_id, ip, reason, created_at FROM plugin_review_reports WHERE identity = ?",
      [source],
    );
    for (const r of sourceReviewReports) {
      await repo.run(
        "INSERT INTO plugin_review_reports (review_id, identity, ip, reason, created_at) VALUES (?,?,?,?,?) ON CONFLICT (review_id, identity) DO NOTHING",
        [r.review_id, target, r.ip ?? null, r.reason ?? "", r.created_at],
      );
      touchedReviewIds.add(String(r.review_id));
    }
    await repo.run("DELETE FROM plugin_review_reports WHERE identity = ?", [source]);

    // 受影响评价的计数按行重算
    for (const reviewId of touchedReviewIds) {
      await repo.run(
        `UPDATE plugin_reviews SET
           helpful_count = (SELECT COUNT(*) FROM plugin_review_helpful_votes WHERE review_id = ?),
           report_count = (SELECT COUNT(*) FROM plugin_review_reports WHERE review_id = ?)
         WHERE id = ?`,
        [reviewId, reviewId, reviewId],
      );
    }

    // 7.5) 插件举报（custom）：举报人改归属去重，plugins.report_count 按行重算
    const touchedPluginIds = new Set<string>();
    const sourcePluginReports = await repo.raw(
      "SELECT plugin_id, ip, reason, created_at FROM plugin_reports WHERE identity = ?",
      [source],
    );
    for (const r of sourcePluginReports) {
      await repo.run(
        "INSERT INTO plugin_reports (plugin_id, identity, ip, reason, created_at) VALUES (?,?,?,?,?) ON CONFLICT (plugin_id, identity) DO NOTHING",
        [r.plugin_id, target, r.ip ?? null, r.reason ?? "", r.created_at],
      );
      touchedPluginIds.add(String(r.plugin_id));
    }
    await repo.run("DELETE FROM plugin_reports WHERE identity = ?", [source]);
    for (const pluginId of touchedPluginIds) {
      await repo.run(
        "UPDATE plugins SET report_count = (SELECT COUNT(*) FROM plugin_reports WHERE plugin_id = ?) WHERE id = ?",
        [pluginId, pluginId],
      );
    }

    // 8) 作者档案 + 已发布插件归属（custom）：owner_key 是身份的不可逆哈希，
    //    合并时必须重键到目标哈希，否则作者页与「我发布的」计数在合并后丢失。
    //    双有档案保留目标（目标是登录身份的公开资料）；插件行改归属并重键，
    //    author 展示串是公开署名文本、不随身份合并改写。
    const sourceKey = pluginOwnerKey(source);
    const targetKey = pluginOwnerKey(target);
    const sourceProfile = await repo.raw("SELECT 1 AS ok FROM plugin_author_profiles WHERE owner_key = ? LIMIT 1", [
      sourceKey,
    ]);
    if (sourceProfile[0]) {
      const targetProfile = await repo.raw("SELECT 1 AS ok FROM plugin_author_profiles WHERE owner_key = ? LIMIT 1", [
        targetKey,
      ]);
      if (targetProfile[0]) {
        await repo.run("DELETE FROM plugin_author_profiles WHERE owner_key = ?", [sourceKey]);
      } else {
        await repo.run("UPDATE plugin_author_profiles SET owner_key = ? WHERE owner_key = ?", [targetKey, sourceKey]);
        stats.authorProfileMoved = true;
      }
    }
    await repo.run("UPDATE plugins SET owner_identity = ?, owner_key = ? WHERE owner_identity = ?", [
      target,
      targetKey,
      source,
    ]);

    // 9) 写别名与合并记录（同一 source/target 只有一条）
    await repo.run(
      `INSERT INTO identity_aliases (alias, canonical, created_at) VALUES (?,?,?)
       ON CONFLICT (alias) DO UPDATE SET canonical = excluded.canonical`,
      [source, target, Date.now()],
    );
    await repo.run(
      `INSERT INTO identity_merges (id, source, target, status, stats, created_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT (source, target) DO UPDATE SET status = 'completed', stats = excluded.stats`,
      [randomUUID(), source, target, "completed", JSON.stringify(stats), Date.now()],
    );

    return { ...stats, source, target, alreadyMerged: false };
  });
}

/** 用户中心概览：一次聚合身份、计数与各域存在性，供 /api/me 使用。 */
export async function getUserCenterOverview(repo: Repository, identity: string): Promise<UserCenterOverview> {
  const canonical = await resolveIdentity(repo, identity);
  const now = Date.now();

  const countRow = (await repo.raw(
    `SELECT
       (SELECT COUNT(*) FROM favorites f INNER JOIN sites s ON s.id = f.site_id AND s.deleted_at IS NULL WHERE f.user_id = ? AND f.deleted_at IS NULL) AS favorites,
       (SELECT COUNT(*) FROM favorite_folders WHERE user_id = ?) AS folders,
       (SELECT COUNT(*) FROM search_history WHERE user_id = ?) AS searches,
       (SELECT COUNT(*) FROM plugin_installs WHERE identity = ? AND removed_at IS NULL) AS active_installs,
       (SELECT COUNT(*) FROM plugin_stars WHERE identity = ?) AS stars,
       (SELECT COUNT(*) FROM plugins WHERE owner_identity = ?) AS authored,
       (SELECT COUNT(*) FROM events WHERE identity = ? AND created_at >= ?) AS recent_events`,
    [canonical, canonical, canonical, canonical, canonical, canonical, canonical, now - 30 * 86_400_000],
  ))[0] as Record<string, unknown> | undefined;

  const num = (v: unknown): number => Number(v ?? 0);

  const profileRow = (await repo.raw(
    "SELECT updated_at FROM user_profiles WHERE user_id = ? LIMIT 1",
    [canonical],
  ))[0];
  const vaultRow = (await repo.raw(
    "SELECT version, updated_at FROM user_vault_sync WHERE user_id = ? LIMIT 1",
    [canonical],
  ))[0];
  const llmRow = (await repo.raw(
    "SELECT 1 AS ok FROM user_llm_configs WHERE identity = ? LIMIT 1",
    [canonical],
  ))[0];
  const aliasRows = await repo.raw(
    "SELECT alias FROM identity_aliases WHERE canonical = ? ORDER BY created_at ASC",
    [canonical],
  );

  const user = await repo.getUser(canonical);

  return {
    identity: canonical,
    user: user
      ? {
          id: user.id,
          username: user.username,
          email: user.email ?? null,
          avatar: user.avatar ?? null,
          source: user.source ?? "local",
        }
      : null,
    counts: {
      favorites: num(countRow?.favorites),
      folders: num(countRow?.folders),
      searches: num(countRow?.searches),
      activePluginInstalls: num(countRow?.active_installs),
      pluginStars: num(countRow?.stars),
      authoredPlugins: num(countRow?.authored),
      recentEvents: num(countRow?.recent_events),
    },
    profile: {
      exists: Boolean(profileRow),
      updatedAt: profileRow ? Number(profileRow.updated_at) : null,
    },
    vault: {
      exists: Boolean(vaultRow),
      version: vaultRow ? Number(vaultRow.version) : null,
      updatedAt: vaultRow ? Number(vaultRow.updated_at) : null,
    },
    llmConfig: { exists: Boolean(llmRow) },
    aliases: aliasRows.map((r) => String(r.alias)),
  };
}

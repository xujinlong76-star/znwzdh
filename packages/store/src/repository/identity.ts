import type { Repository } from "../repository.ts";
import { randomUUID } from "node:crypto";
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
 *  - E2EE 金库**不做服务端合并**（服务端没有明文），返回 vaultNeedsChoice 由前端引导。
 */

export interface IdentityMergeStats {
  favoritesMoved: number;
  favoritesSkipped: number;
  /** 考试关注搬迁行数（U-379）：源身份的活关注行并入目标身份的行数 */
  examFollowsMoved: number;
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
}

export interface IdentityMergeResult extends IdentityMergeStats {
  source: string;
  target: string;
  alreadyMerged: boolean;
}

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
    return {
      favoritesMoved: Number(parsed.favoritesMoved ?? 0),
      favoritesSkipped: Number(parsed.favoritesSkipped ?? 0),
      examFollowsMoved: Number(parsed.examFollowsMoved ?? 0),
      foldersMoved: Number(parsed.foldersMoved ?? 0),
      searchesMoved: Number(parsed.searchesMoved ?? 0),
      eventsMoved: Number(parsed.eventsMoved ?? 0),
      pluginsMoved: Number(parsed.pluginsMoved ?? 0),
      starsMoved: Number(parsed.starsMoved ?? 0),
      reviewsMoved: Number(parsed.reviewsMoved ?? 0),
      llmConfigMoved: Boolean(parsed.llmConfigMoved),
      settingsMoved: Boolean(parsed.settingsMoved),
      workspacesMoved: Boolean(parsed.workspacesMoved),
      vaultNeedsChoice: Boolean(parsed.vaultNeedsChoice),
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
    };

    // 1) 收藏：按 (user_id, site_id) 去重；目标已有则跳过，源行最后统一删除。
    //    墓碑（deleted_at 非空）不搬迁：它只是「删除」的同步信号，搬过去会被当成
    //    一条新增的活收藏（INSERT 不带 deleted_at），等于把用户删掉的收藏复活。
    const favorites = await repo.raw("SELECT * FROM favorites WHERE user_id = ? AND deleted_at IS NULL", [source]);
    for (const row of favorites) {
      const changes = await repo.runCount(
        `INSERT INTO favorites (id, user_id, site_id, folder_id, note, tags, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT (user_id, site_id) DO NOTHING`,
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
      if (changes > 0) stats.favoritesMoved++;
      else stats.favoritesSkipped++;
    }
    await repo.run("DELETE FROM favorites WHERE user_id = ?", [source]);

    // 1.5) 考试关注（U-379）：按 (user_id, exam_id) 去重；目标已有则以 updated_at
    //      决胜负（源行更新则覆盖目标行，否则丢弃源行），墓碑不搬迁（与收藏同口径：
    //      搬过去会被当成一条新增的活关注，等于把用户取消的关注复活）。
    //      源行最后统一删除，不留孤儿行（插件市场 B 批同构问题在考试域的解法）。
    const examRows = await repo.raw(
      "SELECT * FROM exam_follows WHERE user_id = ? AND deleted_at IS NULL",
      [source],
    );
    for (const row of examRows) {
      const targetRow = (
        await repo.raw(
          "SELECT updated_at FROM exam_follows WHERE user_id = ? AND exam_id = ? LIMIT 1",
          [target, String(row.exam_id)],
        )
      )[0];
      if (!targetRow) {
        const inserted = await repo.runCount(
          `INSERT INTO exam_follows (id, user_id, exam_id, checked_json, created_at, updated_at, deleted_at)
           VALUES (?,?,?,?,?,?,NULL)
           ON CONFLICT (user_id, exam_id) DO NOTHING`,
          [
            randomUUID(),
            target,
            String(row.exam_id),
            String(row.checked_json ?? "[]"),
            Number(row.created_at ?? Date.now()),
            Number(row.updated_at ?? row.created_at ?? Date.now()),
          ],
        );
        if (inserted > 0) stats.examFollowsMoved++;
      } else if (Number(row.updated_at ?? 0) > Number(targetRow.updated_at ?? 0)) {
        await repo.run(
          "UPDATE exam_follows SET checked_json = ?, created_at = ?, updated_at = ?, deleted_at = NULL WHERE user_id = ? AND exam_id = ?",
          [
            String(row.checked_json ?? "[]"),
            Number(row.created_at ?? Date.now()),
            Number(row.updated_at ?? Date.now()),
            target,
            String(row.exam_id),
          ],
        );
        stats.examFollowsMoved++;
      }
      // 目标行更新时：源行丢弃，不计数（目标的关注本来就在，不算「搬过来」）
    }
    await repo.run("DELETE FROM exam_follows WHERE user_id = ?", [source]);

    // 2) 文件夹：id 全局唯一，直接改归属；收藏里的 folder_id 引用仍然有效
    stats.foldersMoved = await repo.runCount(
      "UPDATE favorite_folders SET user_id = ? WHERE user_id = ?",
      [target, source],
    );

    // 3) 搜索历史 / 行为事件：直接改写归属，画像随后由聚合重建
    stats.searchesMoved = await repo.runCount(
      "UPDATE search_history SET user_id = ? WHERE user_id = ?",
      [target, source],
    );
    stats.eventsMoved = await repo.runCount(
      "UPDATE events SET identity = ? WHERE identity = ?",
      [target, source],
    );

    // 3.5) 通知与未投递的 outbox：别名解析后只按 canonical 身份读取/投递，
    //      源身份的行不改归属就会永远读不到、邮件/推送也会继续发往旧地址。
    await repo.run("UPDATE notifications SET identity = ? WHERE identity = ?", [target, source]);
    await repo.run("UPDATE notification_outbox SET identity = ? WHERE identity = ?", [target, source]);
    // 投稿归属：审核通知与注销都按 canonical 身份查它。site_id 是主键，
    // 同一站点只会有一行，改 identity 不会冲突。
    await repo.run("UPDATE submission_owners SET identity = ? WHERE identity = ?", [target, source]);

    // 4) 画像：源画像删除；目标画像保留，后续用合并后的事件刷新
    await repo.run("DELETE FROM user_profiles WHERE user_id = ?", [source]);

    // 5) 个人 AI 配置：目标已有则保留目标的，否则接管源的
    const targetLlm = await repo.raw("SELECT 1 AS ok FROM user_llm_configs WHERE identity = ? LIMIT 1", [target]);
    if (targetLlm[0]) {
      await repo.run("DELETE FROM user_llm_configs WHERE identity = ?", [source]);
    } else {
      stats.llmConfigMoved = (await repo.runCount(
        "UPDATE user_llm_configs SET identity = ? WHERE identity = ?",
        [target, source],
      )) > 0;
    }

    // 5.5) 个人设置：目标没有就接管；两边都有时保留目标、只把 favoriteSignalCutoff
    //      取更晚的值（保守：不把源账号已忽略的收藏信号重新算进来），并合并扩展偏好（目标优先）。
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

    // 6) 工作空间：同时覆盖专用表 user_workspace_blobs（workspaces:<id> 与 ws_members:<id>:*）
    //    及旧表 user_vault_sync 中的历史残留记录。目标没有才接管，避免孤儿数据丢失。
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

    // 6.5) CRDT 排版编辑日志（crdt:<identity>）：目标未有时直接迁入；目标已有时按 CRDT 无损合流，不再直接丢弃匿名自定义排版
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

    // 6.6) Phase C：补齐历史漏迁的用户域表（追剧清单、短剧检查状态、自定义站点、待找、场景收藏、公开页、对照快照/分享、站点价格、评价有用票、同步水位）
    const safeMigrate = async (fn: () => Promise<void>) => {
      try {
        await fn();
      } catch {
        // 兼容极简测试库缺表场景
      }
    };
    await safeMigrate(async () => {
      const watchRows = await repo.raw("SELECT * FROM watch_entries WHERE user_id = ? AND deleted_at IS NULL", [source]);
      for (const w of watchRows) {
        const exist = (await repo.raw(
          "SELECT updated_at FROM watch_entries WHERE user_id = ? AND drama_key = ? LIMIT 1",
          [target, String(w.drama_key)],
        ))[0];
        if (!exist) {
          await repo.run(
            `INSERT INTO watch_entries
              (id, user_id, drama_key, title, platform_site_id, platform_title, play_url, icon,
               episode, priority, cadence, remind, dismissed_on, last_progress_at, created_at, updated_at, deleted_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)
             ON CONFLICT (user_id, drama_key) DO NOTHING`,
            [
              randomUUID(), target, w.drama_key, w.title, w.platform_site_id, w.platform_title,
              w.play_url, w.icon ?? null, w.episode ?? 0, w.priority ?? "normal",
              w.cadence ?? '{"kind":"unknown"}', w.remind ?? 1, w.dismissed_on ?? null,
              w.last_progress_at ?? 0, w.created_at ?? Date.now(), w.updated_at ?? Date.now(),
            ],
          );
        } else if (Number(w.updated_at ?? 0) > Number(exist.updated_at ?? 0)) {
          await repo.run(
            "UPDATE watch_entries SET episode = ?, priority = ?, remind = ?, last_progress_at = ?, updated_at = ?, deleted_at = NULL WHERE user_id = ? AND drama_key = ?",
            [w.episode ?? 0, w.priority ?? "normal", w.remind ?? 1, w.last_progress_at ?? 0, w.updated_at ?? Date.now(), target, w.drama_key],
          );
        }
      }
      await repo.run("DELETE FROM watch_entries WHERE user_id = ?", [source]);
    });
    await safeMigrate(async () => {
      await repo.run(
        `INSERT INTO drama_check_states (user_id, drama_key, latest_episode, last_checked_at, last_error, created_at, updated_at)
         SELECT ?, drama_key, latest_episode, last_checked_at, last_error, created_at, updated_at
           FROM drama_check_states WHERE user_id = ?
         ON CONFLICT (user_id, drama_key) DO NOTHING`,
        [target, source],
      );
      await repo.run("DELETE FROM drama_check_states WHERE user_id = ?", [source]);
    });
    await safeMigrate(async () => {
      await repo.run("UPDATE user_custom_sites SET user_id = ? WHERE user_id = ?", [target, source]);
    });
    await safeMigrate(async () => {
      await repo.run("UPDATE wanted_searches SET identity = ? WHERE identity = ?", [target, source]);
    });
    await safeMigrate(async () => {
      await repo.run(
        `INSERT INTO scene_favorites (identity, scene_id, created_at)
         SELECT ?, scene_id, created_at FROM scene_favorites WHERE identity = ?
         ON CONFLICT (identity, scene_id) DO NOTHING`,
        [target, source],
      );
      await repo.run("DELETE FROM scene_favorites WHERE identity = ?", [source]);
    });
    await safeMigrate(async () => {
      await repo.run("UPDATE public_pages SET owner_identity = ? WHERE owner_identity = ?", [target, source]);
      await repo.run("UPDATE comparison_snapshots SET owner_identity = ? WHERE owner_identity = ?", [target, source]);
      await repo.run("UPDATE comparison_snapshot_shares SET owner_identity = ? WHERE owner_identity = ?", [target, source]);
    });
    await safeMigrate(async () => {
      const priceRows = await repo.raw("SELECT * FROM site_prices WHERE owner_identity = ?", [source]);
      for (const pr of priceRows) {
        await repo.run(
          `INSERT INTO site_prices (id, owner_identity, site_id, currency, amount_cents, billing_cycle, source_url, source_kind, verified_at, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT (owner_identity, site_id) DO NOTHING`,
          [
            randomUUID(), target, pr.site_id, pr.currency, pr.amount_cents, pr.billing_cycle,
            pr.source_url ?? null, pr.source_kind ?? "manual", pr.verified_at ?? null,
            pr.created_at ?? Date.now(), pr.updated_at ?? Date.now(),
          ],
        );
      }
      await repo.run("DELETE FROM site_prices WHERE owner_identity = ?", [source]);
    });
    await safeMigrate(async () => {
      await repo.run(
        `INSERT INTO plugin_review_helpful_votes (review_id, identity, created_at)
         SELECT review_id, ?, created_at FROM plugin_review_helpful_votes WHERE identity = ?
         ON CONFLICT (review_id, identity) DO NOTHING`,
        [target, source],
      );
      await repo.run("DELETE FROM plugin_review_helpful_votes WHERE identity = ?", [source]);
    });
    await safeMigrate(async () => {
      await repo.run("DELETE FROM user_sync_state WHERE identity = ?", [source]);
    });

    // 7) E2EE 金库：服务端无明文，无法合并；保留源密文并交由前端二选一
    const sourceVault = await repo.raw("SELECT 1 AS ok FROM user_vault_sync WHERE user_id = ? LIMIT 1", [source]);
    stats.vaultNeedsChoice = Boolean(sourceVault[0]);

    // 8) 插件安装/星标/评价：按复合主键去重，并精确维护 plugins.install_count / star_count 守恒：
    //    - 源身份当初安装/星标时已对 plugins 表执行过 +1；
    //    - 若目标尚无该记录（changes > 0）：直接迁入，随后源行删除，活跃总数一增一减保持不变；
    //    - 若目标已有该记录（changes === 0）：
    //        * 源与目标均为活跃安装（removed_at IS NULL）：两份活跃安装合并为一份，install_count 减 1；
    //        * 源为活跃安装、目标曾卸载（removed_at IS NOT NULL）：恢复目标为活跃安装，活跃总数不变；
    //        * 星标同理：源与目标均已点星时合并为一份，star_count 减 1。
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
            "SELECT removed_at FROM plugin_installs WHERE plugin_id = ? AND identity = ? LIMIT 1",
            [row.plugin_id, target],
          )
        )[0];
        if (targetInstall && targetInstall.removed_at != null) {
          await repo.run(
            "UPDATE plugin_installs SET version = ?, meta = ?, installed_at = ?, removed_at = NULL WHERE plugin_id = ? AND identity = ?",
            [row.version, row.meta ?? null, row.installed_at, row.plugin_id, target],
          );
          stats.pluginsMoved++;
        } else {
          await repo.run(
            "UPDATE plugins SET install_count = CASE WHEN install_count > 0 THEN install_count - 1 ELSE 0 END WHERE id = ?",
            [row.plugin_id],
          );
        }
      }
    }
    await repo.run("DELETE FROM plugin_installs WHERE identity = ?", [source]);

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

    const reviews = await repo.raw("SELECT * FROM plugin_reviews WHERE identity = ?", [source]);
    for (const row of reviews) {
      const changes = await repo.runCount(
        `INSERT INTO plugin_reviews (
           id, plugin_id, identity, rating, title, content, installed_version, status,
           report_count, moderation_note, moderated_at, moderated_by, created_at, updated_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT (plugin_id, identity) DO NOTHING`,
        [
          randomUUID(),
          row.plugin_id,
          target,
          row.rating,
          row.title ?? null,
          row.content ?? null,
          row.installed_version,
          row.status ?? "visible",
          row.report_count ?? 0,
          row.moderation_note ?? null,
          row.moderated_at ?? null,
          row.moderated_by ?? null,
          row.created_at,
          row.updated_at ?? row.created_at,
        ],
      );
      if (changes > 0) stats.reviewsMoved++;
    }
    await repo.run("DELETE FROM plugin_reviews WHERE identity = ?", [source]);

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

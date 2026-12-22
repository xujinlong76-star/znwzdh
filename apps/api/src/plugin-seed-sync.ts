/**
 * 官方种子同步的执行体（B3 异步化后路由与任务共用）。
 *
 * 原实现住在 POST /api/admin/plugins/seed-sync 的请求处理器里：循环全部种子
 * 定义逐个建/改插件、返回 200 + 全量结果。种子数增长后单次请求越来越长，
 * 超时/中断会丢一半进度。B3 把它抽到这里，路由只负责入队（202），真正的
 * 同步由 `plugin_seed_sync` 任务在 Runner 里执行。
 *
 * 语义与旧实现逐字一致（只加了两处与执行位置无关的扩展）：
 *  - 组合包排在最后（成员先存在，整包才不会被拒）；
 *  - 内容判等比键序而非比字节：清单键序不是不变量，语义相同即 up_to_date，
 *    否则每次同步都会把整批插件刷回待审 + 重新入索引；
 *  - 扩展 1（进度）：每处理一条调一次 `onProgress(done, total)`，任务侧据此
 *    写 jobs.progress_*，状态端点据此画进度条；
 *  - 扩展 2（取消）：每条处理前调一次 `shouldStop()`，成立即停手并返回
 *    `cancelled: true`——已提交的分片保留（与备份恢复同一口径：取消 ≠ 撤销），
 *    未开始的不写；已处理的索引与审计仍正常落盘，不谎报「什么都没发生」。
 *
 * 单条失败不中断整批：失败的那条记 `failed` + error，其余继续——与旧实现一致。
 * 只有基础设施异常（库不可写等）才抛错，交给 Runner 按退避重试。
 */
import { seedPluginDefs } from "./seed-plugins.ts";
import { retireSeedBundles, type RetiredBundleDetail } from "./seed-retirements.ts";
import { indexPluginsBatch, indexItemFromManifest, type IndexPluginItem } from "./index-plugin.ts";
import {
  validatePluginManifestWithCatalog,
  comparePluginVersions,
  canonicalJsonStringify,
} from "@navhub/core";
import type { AppContext } from "./context.ts";

export interface PluginSeedSyncDetail {
  slug: string;
  action: "added" | "updated" | "up_to_date" | "failed";
  version: string;
  error?: string;
}

export interface PluginSeedSyncSummary {
  total: number;
  added: number;
  updated: number;
  upToDate: number;
  failed: number;
}

export interface PluginSeedSyncResult {
  ok: true;
  summary: PluginSeedSyncSummary;
  details: PluginSeedSyncDetail[];
  /** 本次退役的种子组合包（2026-12-11 #43；无退役动作时为空数组） */
  retiredBundles: RetiredBundleDetail[];
  syncedAt: number;
}

export interface RunPluginSeedSyncOptions {
  actor: string;
  actorKind: string;
  ip?: string | null;
  /** 每处理一条调用一次（done 从 1 开始，total 为种子总数） */
  onProgress?: (done: number, total: number) => Promise<void> | void;
  /** 下一条处理前该不该收手（取消/预算到点） */
  shouldStop?: () => boolean;
}

export async function runPluginSeedSync(
  ctx: AppContext,
  opts: RunPluginSeedSyncOptions,
): Promise<{ result: PluginSeedSyncResult; cancelled: boolean }> {
  // 组合包退役（2026-12-11 #43）：先迁移安装并删除退役组合包行，
  // 再同步现行种子（成员插件由下面的 upsert 保证存在与最新）。
  const retirement = await retireSeedBundles(ctx, {
    actor: opts.actor,
    actorKind: opts.actorKind,
    ip: opts.ip ?? null,
  });

  const defs = seedPluginDefs();
  const orderedDefs = [
    ...defs.filter((d) => (d.manifest as { kind?: string } | null)?.kind !== "bundle"),
    ...defs.filter((d) => (d.manifest as { kind?: string } | null)?.kind === "bundle"),
  ];

  let added = 0;
  let updated = 0;
  let upToDate = 0;
  let failed = 0;
  const details: PluginSeedSyncDetail[] = [];
  const pendingIndex: IndexPluginItem[] = [];
  let cancelled = false;

  for (let i = 0; i < orderedDefs.length; i++) {
    if (opts.shouldStop?.()) {
      cancelled = true;
      break;
    }
    const def = orderedDefs[i]!;
    const validated = validatePluginManifestWithCatalog(def.manifest);
    if (!validated.ok) {
      failed++;
      details.push({ slug: def.slug, action: "failed", version: "unknown", error: validated.errors.join("; ") });
      await opts.onProgress?.(i + 1, orderedDefs.length);
      continue;
    }

    try {
      const existing = await ctx.repo.getPluginBySlug(def.slug);
      if (!existing) {
        const created = await ctx.repo.createPlugin(
          {
            manifest: validated.manifest,
            author: validated.manifest.author ?? "58q8官方",
            authorKind: "seed",
            ownerIdentity: "seed",
            source: "seed",
            status: def.status,
            slug: def.slug,
          },
          { actor: opts.actor, actorKind: opts.actorKind, ip: opts.ip ?? undefined },
        );
        if (def.status === "published") {
          pendingIndex.push(indexItemFromManifest(created.slug, created.manifest));
        }
        added++;
        details.push({ slug: def.slug, action: "added", version: validated.manifest.version });
      } else {
        const versionBumped = comparePluginVersions(validated.manifest.version, existing.version) > 0;
        // 比内容而非比字节：清单键序不是承诺过的不变量（自由结构的 config/tokens
        // 保留源对象键序，清理函数跨版本重建时字段顺序也会变），
        // JSON.stringify 会把语义相同的清单判成 updated（重置待审 + 重新入索引）。
        const contentChanged =
          canonicalJsonStringify(existing.manifest) !== canonicalJsonStringify(validated.manifest);
        if (versionBumped || contentChanged) {
          await ctx.repo.updatePlugin(def.slug, validated.manifest, {
            actor: opts.actor,
            actorKind: opts.actorKind,
            ip: opts.ip ?? undefined,
          });
          if (def.status === "published") {
            await ctx.repo.reviewPlugin(def.slug, "approve", "官方种子资源在线同步自动上架", {
              actor: opts.actor,
              actorKind: opts.actorKind,
              ip: opts.ip ?? undefined,
            });
            pendingIndex.push(indexItemFromManifest(def.slug, validated.manifest));
          }
          updated++;
          details.push({ slug: def.slug, action: "updated", version: validated.manifest.version });
        } else {
          upToDate++;
          details.push({ slug: def.slug, action: "up_to_date", version: existing.version });
        }
      }
    } catch (err) {
      failed++;
      details.push({
        slug: def.slug,
        action: "failed",
        version: validated.manifest.version,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    await opts.onProgress?.(i + 1, orderedDefs.length);
  }

  if (pendingIndex.length > 0) {
    await indexPluginsBatch(ctx, pendingIndex);
  }

  await ctx.repo.audit({
    actor: opts.actor,
    actorKind: opts.actorKind,
    action: "plugin.seed_sync",
    target: "catalog",
    diff: { added, updated, upToDate, failed, total: defs.length, ...(cancelled ? { cancelled: true } : {}) },
    ip: opts.ip ?? undefined,
  });

  return {
    result: {
      ok: true,
      summary: {
        total: defs.length,
        added,
        updated,
        upToDate,
        failed,
      },
      details,
      retiredBundles: retirement.retired,
      syncedAt: Date.now(),
    },
    cancelled,
  };
}

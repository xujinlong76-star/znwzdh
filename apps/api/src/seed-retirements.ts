/**
 * 种子退役处置（2026-12-11 无用功能整删 #43）：组合包 15 个退役。
 *
 * 组合包种子定义已从 seed-data 删除，但存量库里已有组合包插件行与用户安装
 * 记录。种子同步（seed.ts 启动播种与 plugin_seed_sync 任务）每次运行先跑
 * 本处置，幂等收敛：
 *
 * 1. 只处置种子自有的组合包行（kind='bundle' 且 source='seed'）——用户
 *    自行发布的同名/同类插件不在退役名单内，绝不误伤。
 * 2. 安装迁移不丢数据：组合包安装时成员本就是逐个真实安装的
 *    （installPlugin 对 bundle 递归安装成员并另记一行组合包安装），
 *    退役时对每个仍活跃的组合包安装身份，逐个成员补齐单插件安装
 *    （installPlugin 幂等，已装的成员不重复计数）；组合包安装处于停用
 *    状态时，本次新补的成员安装同步停用，保留用户的停用意图，
 *    原本就单独装好的成员不受影响。
 * 3. 成员补齐后删除组合包行及其附属行（安装/星标/举报/版本/评价与其
 *    有用票与举报/向量/短链），并移除搜索索引。评价是针对组合包产品
 *    本身的，成员插件各自的评价保留不动；删除计数写入审计 diff 留痕。
 * 4. 成员缺失/未上架时跳过该成员并计数申报（成员插件本身保留在市场，
 *    用户仍可手动安装），不因单个成员失效阻断整批退役。
 */
import type { AppContext } from "./context.ts";
import { removePluginIndex } from "./index-plugin.ts";

/** 2026-12-11 退役的 15 个种子组合包 slug（原 seed-data/bundles* 定义）。 */
export const RETIRED_SEED_BUNDLE_SLUGS: readonly string[] = [
  "ai-agentic-future-bundle",
  "ai-power-bundle",
  "cn-life-bundle",
  "creator-growth-bundle",
  "designer-starter-bundle",
  "family-life-bundle",
  "fullstack-pro-bundle",
  "geek-starter-bundle",
  "legal-pro-bundle",
  "news-reader-bundle",
  "life-essentials-bundle",
  "learner-bundle",
  "investor-bundle",
  "creator-bundle",
  "gamer-bundle",
];

export interface RetiredBundleDetail {
  slug: string;
  /** 迁移了安装记录的身份数 */
  installsMigrated: number;
  /** 本次新补齐的成员单插件安装数 */
  memberInstallsAdded: number;
  /** 因成员缺失/未上架/安装失败跳过的成员数 */
  membersSkipped: number;
  /** 随组合包行一并删除的评价数（审计留痕） */
  reviewsRemoved: number;
}

export interface RetireSeedBundlesResult {
  retired: RetiredBundleDetail[];
  /** 名单内但库中不存在或非种子自有、跳过处置的 slug */
  skipped: string[];
}

interface BundleInstallRow {
  identity: string;
  disabled_at: number | null;
}

function bundleMemberSlugs(manifest: unknown): string[] {
  const payload = (manifest as { payload?: { items?: Array<{ slug?: unknown }> } } | null)?.payload;
  const items = Array.isArray(payload?.items) ? payload.items : [];
  return items
    .map((item) => (typeof item?.slug === "string" ? item.slug : ""))
    .filter((slug) => slug.length > 0);
}

/**
 * 退役种子组合包：迁移安装 → 删除组合包行。幂等：行不存在即跳过，
 * 重复运行（每次种子同步）结果收敛为零动作。
 */
export async function retireSeedBundles(
  ctx: AppContext,
  actor: { actor: string; actorKind: string; ip?: string | null },
): Promise<RetireSeedBundlesResult> {
  const retired: RetiredBundleDetail[] = [];
  const skipped: string[] = [];
  const pluginActor = { actor: actor.actor, actorKind: actor.actorKind, ip: actor.ip ?? undefined };

  for (const slug of RETIRED_SEED_BUNDLE_SLUGS) {
    const plugin = await ctx.repo.getPluginBySlug(slug);
    if (!plugin || plugin.kind !== "bundle" || plugin.source !== "seed") {
      skipped.push(slug);
      continue;
    }
    const memberSlugs = bundleMemberSlugs(plugin.manifest);
    const installRows = (await ctx.repo.raw(
      "SELECT identity, disabled_at FROM plugin_installs WHERE plugin_id = ? AND removed_at IS NULL",
      [plugin.id],
    )) as unknown as BundleInstallRow[];

    let installsMigrated = 0;
    let memberInstallsAdded = 0;
    let membersSkipped = 0;
    for (const row of installRows) {
      const identity = String(row.identity);
      let migratedAny = false;
      for (const memberSlug of memberSlugs) {
        try {
          const member = await ctx.repo.getPluginBySlug(memberSlug);
          if (!member || member.status !== "published") {
            membersSkipped++;
            continue;
          }
          const before = await ctx.repo.getPluginInstall(member.id, identity);
          const result = await ctx.repo.installPlugin(memberSlug, identity, pluginActor);
          if (!result.alreadyInstalled) {
            memberInstallsAdded++;
            // 组合包停用中：本次新补的成员安装同步停用，保留用户停用意图；
            // 原本单独装好的成员（before 活跃）不被连带停用。
            if (row.disabled_at != null && (!before || before.removedAt !== null)) {
              await ctx.repo.disablePluginInstall(memberSlug, identity, pluginActor).catch(() => {
                // 同步停用失败不阻断迁移：成员安装已补齐，停用态可由用户在插件页再操作。
              });
            }
          }
          migratedAny = true;
        } catch {
          membersSkipped++;
        }
      }
      if (migratedAny) installsMigrated++;
    }

    // 删除组合包附属行与插件行（单事务：要么全删要么不删，不留悬空引用）。
    let reviewsRemoved = 0;
    await ctx.repo.withTransaction(async () => {
      const reviewRows = await ctx.repo.raw("SELECT id FROM plugin_reviews WHERE plugin_id = ?", [plugin.id]);
      reviewsRemoved = reviewRows.length;
      for (const review of reviewRows) {
        const reviewId = String((review as { id: unknown }).id);
        await ctx.repo.runCount("DELETE FROM plugin_review_helpful_votes WHERE review_id = ?", [reviewId]);
        await ctx.repo.runCount("DELETE FROM plugin_review_reports WHERE review_id = ?", [reviewId]);
      }
      await ctx.repo.runCount("DELETE FROM plugin_reviews WHERE plugin_id = ?", [plugin.id]);
      await ctx.repo.runCount("DELETE FROM plugin_installs WHERE plugin_id = ?", [plugin.id]);
      await ctx.repo.runCount("DELETE FROM plugin_stars WHERE plugin_id = ?", [plugin.id]);
      await ctx.repo.runCount("DELETE FROM plugin_reports WHERE plugin_id = ?", [plugin.id]);
      await ctx.repo.runCount("DELETE FROM plugin_versions WHERE plugin_id = ?", [plugin.id]);
      await ctx.repo.runCount("DELETE FROM plugin_embeddings WHERE slug = ?", [slug]);
      await ctx.repo.runCount("DELETE FROM short_links WHERE plugin_slug = ?", [slug]);
      await ctx.repo.runCount("DELETE FROM plugins WHERE id = ?", [plugin.id]);
    });
    await removePluginIndex(ctx, slug).catch(() => {
      // 索引清理失败不阻断退役：插件行已在事务内删除，索引残留由下次索引重建清掉。
    });

    retired.push({ slug, installsMigrated, memberInstallsAdded, membersSkipped, reviewsRemoved });
  }

  if (retired.length > 0) {
    await ctx.repo.audit({
      actor: actor.actor,
      actorKind: actor.actorKind,
      action: "plugin.seed_bundle_retire",
      target: "catalog",
      diff: { retired },
      ip: actor.ip ?? undefined,
    }).catch(() => {
      // 审计写入失败不阻断退役结果返回：退役本身已落库，审计缺失不回滚已完成迁移。
    });
  }
  return { retired, skipped };
}

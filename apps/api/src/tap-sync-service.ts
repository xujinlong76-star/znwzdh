/**
 * 订阅源（Tap）同步服务（P14-C2）。
 *
 * 手动同步（plugin_tap_sync 任务，B3 异步化后由路由入队）与 tap_sync
 * 每日任务共用同一条同步路径，保证两种触发的导入/更新/计数口径完全
 * 一致。并发安全由 plugin_taps 行租约承担：认领失败（租约被占）直接
 * 以 busy 拒绝，不排队、不双跑。
 *
 * 增量更新口径：
 *  - 清单条目命中已存在插件时按名字匹配；仅 source='tap' 的插件允许被
 *    Tap 更新（用户自己发布的同名插件绝不被订阅源劫持）；
 *  - 版本严格递增才走 updatePlugin（内容回 pending 待审，P0-1 口径），
 *    更新与新导入同批入队 plugin_audit 复检（URL 探活证据随审计走）；
 *  - 新导入默认 pending，未经审计不上架。
 */
import { guardedFetch } from "@navhub/ai";
import { comparePluginVersions, validatePluginManifestWithCatalog } from "@navhub/core";
import type { PluginTapRecord } from "@navhub/store";
import type { AppContext } from "./context.ts";
import { extractManifestUrls } from "./ai-plugin-auditor.ts";
import { getAuditQueue } from "./audit-queue-service.ts";
import { indexItemFromManifest, indexPluginsBatch, type IndexPluginItem } from "./index-plugin.ts";

/**
 * 单次订阅源同步最多处理多少条清单条目（NAVHUB_TAP_IMPORT_MAX 可调）。
 * 清单长度来自远端，属于外部输入；处理上限必须在本侧成立。
 */
const MAX_TAP_IMPORT_ITEMS = (() => {
  const raw = process.env.NAVHUB_TAP_IMPORT_MAX;
  if (raw === undefined || raw.trim() === "") return 500;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    // Math.max(1, NaN) = NaN 会让 slice(0, NaN) 静默导入 0 条且不报 truncated。
    console.warn(`[navhub] NAVHUB_TAP_IMPORT_MAX 非法值 ${JSON.stringify(raw)}，回退默认 500`);
    return 500;
  }
  return Math.max(1, Math.floor(n));
})();

/** 同步租约时长：抓取 8s + 至多 500 条导入，15 分钟足够；循环内每 50 条续租 */
const TAP_SYNC_LEASE_MS = 15 * 60_000;

export type TapSyncErrorKind = "not_found" | "busy" | "fetch_failed";

export class TapSyncError extends Error {
  readonly kind: TapSyncErrorKind;
  constructor(kind: TapSyncErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface TapSyncResult {
  ok: true;
  /** 中途停手（取消/停机）时的部分结果为 true：已导入的保留，未开始的不写 */
  cancelled: boolean;
  fetchedCount: number;
  processedCount: number;
  importedCount: number;
  updatedCount: number;
  skippedDuplicate: number;
  /** 清单校验不通过（缺字段 / 不在目录 / 名称非法） */
  rejectedInvalid: number;
  /** 校验通过但写库失败 */
  failedWrite: number;
  /** 插件已写入但复检任务入队失败的条数（插件停在 pending，不会误上架） */
  auditEnqueueFailed: number;
  /** 清单被处理上限截断 */
  truncated: boolean;
  importCap: number;
  tap: PluginTapRecord;
}

interface ExistingPluginRow {
  slug: string;
  version: string;
  kind: string;
  source: string;
}

/**
 * 同步一个订阅源：认领租约 → 抓取清单 → 逐条导入/增量更新 → 收尾写计数。
 * @throws TapSyncError not_found（源不存在）/ busy（租约被占）/ fetch_failed（抓取失败）
 */
export async function syncPluginTap(
  ctx: AppContext,
  tapId: string,
  opts?: {
    ip?: string;
    /** 每处理一条调用一次（done 从 1 开始，total 为本轮待处理条数） */
    onProgress?: (done: number, total: number) => Promise<void> | void;
    /** 下一条处理前该不该收手（取消/预算到点） */
    shouldStop?: () => boolean;
  },
): Promise<TapSyncResult> {
  const tap = await ctx.repo.getPluginTap(tapId);
  if (!tap) {
    throw new TapSyncError("not_found", "订阅源不存在");
  }
  let lease = await ctx.repo.claimPluginTapSync(tapId, TAP_SYNC_LEASE_MS);
  if (lease === null) {
    throw new TapSyncError("busy", "该订阅源正在同步中，请稍后再试");
  }

  let fetchedCount = 0;
  let processedCount = 0;
  let importedCount = 0;
  let updatedCount = 0;
  let skippedDuplicate = 0;
  let rejectedInvalid = 0;
  let failedWrite = 0;
  let auditEnqueueFailed = 0;
  let truncated = false;
  let cancelled = false;
  try {
    const res = await guardedFetch(tap.url, { timeoutMs: 8000 });
    if (res.status !== 200) {
      throw new TapSyncError("fetch_failed", `订阅源响应异常 (HTTP ${res.status})`);
    }
    let data: unknown;
    try {
      data = JSON.parse(res.body);
    } catch {
      // 200 但正文不是 JSON（远端回了 HTML 错误页/门户页等）：原始 SyntaxError
      // 是英文引擎文案，进状态端点与 toast 后管理员无从判断，换成人话原因。
      throw new TapSyncError("fetch_failed", "订阅源清单不是有效的 JSON（远端返回了非 JSON 内容，请检查订阅源链接）");
    }
    const dataRecord =
      data && typeof data === "object" && !Array.isArray(data) ? (data as { plugins?: unknown }) : null;
    const pluginList: unknown[] = Array.isArray(data)
      ? data
      : Array.isArray(dataRecord?.plugins)
        ? dataRecord.plugins
        : [];

    fetchedCount = pluginList.length;
    const items = pluginList.slice(0, MAX_TAP_IMPORT_ITEMS);
    // 截断判定与 MAX 上限比（items 是 slice(0, MAX) 的结果，与按条数选源无关）
    truncated = pluginList.length > MAX_TAP_IMPORT_ITEMS;

    // 已存在插件按名字建索引（plugins.name 无唯一约束，同名多行时优先 Tap 来源那条）
    const existingRows = await ctx.repo.raw("SELECT slug, name, version, kind, source FROM plugins");
    const existingByName = new Map<string, ExistingPluginRow>();
    for (const row of existingRows as Array<Record<string, unknown>>) {
      const name = String(row.name);
      const candidate: ExistingPluginRow = {
        slug: String(row.slug),
        version: String(row.version ?? ""),
        kind: String(row.kind ?? ""),
        source: String(row.source ?? "user"),
      };
      const current = existingByName.get(name);
      if (!current || (current.source !== "tap" && candidate.source === "tap")) {
        existingByName.set(name, candidate);
      }
    }

    const auditQueue = getAuditQueue(ctx.repo);
    const enqueueRecheck = async (slug: string, manifest: Parameters<typeof extractManifestUrls>[0]) => {
      try {
        await auditQueue.enqueue({ slug, urls: extractManifestUrls(manifest) });
      } catch {
        // 入队失败不回滚已写入的插件：它停在 pending 不会上架，计数如实报出
        auditEnqueueFailed += 1;
      }
    };

    const pendingIndex: IndexPluginItem[] = [];
    let sinceRenew = 0;
    for (const item of items) {
      if (opts?.shouldStop?.()) {
        cancelled = true;
        break;
      }
      processedCount++;
      const validated = validatePluginManifestWithCatalog(item);
      // 每一条被跳过的原因都要计数：以前 continue 什么都不留，
      // 管理员只看到「发现 40 个、导入 3 个」，无从判断剩下 37 个是重复、不合规还是写库失败。
      if (!validated.ok) {
        rejectedInvalid += 1;
        await opts?.onProgress?.(processedCount, items.length);
        continue;
      }
      const manifest = validated.manifest;
      const existing = existingByName.get(manifest.name);

      if (!existing) {
        try {
          const imported = await ctx.repo.createPlugin(
            {
              manifest,
              author: manifest.author || tap.name,
              authorKind: "tap",
              source: "tap",
              // P0-1 口径：Tap 同步导入默认 pending，未经审计不上架
              status: "pending",
            },
            {
              actor: tap.name,
              actorKind: "tap",
              ip: opts?.ip,
            },
          );
          // 同一份清单里的重名也要挡住（原来靠每次都查库才碰巧挡住）
          existingByName.set(manifest.name, {
            slug: imported.slug,
            version: manifest.version,
            kind: manifest.kind,
            source: "tap",
          });
          pendingIndex.push(indexItemFromManifest(imported.slug, imported.manifest));
          importedCount++;
          await enqueueRecheck(imported.slug, manifest);
        } catch {
          // 单条导入失败不阻断整批，但条数必须报出来
          failedWrite += 1;
        }
      } else if (existing.source !== "tap") {
        // 同名的是用户/种子插件：订阅源无权更新别人的插件，按重名跳过
        skippedDuplicate += 1;
      } else if (comparePluginVersions(manifest.version, existing.version) > 0) {
        try {
          const updated = await ctx.repo.updatePlugin(existing.slug, manifest, {
            actor: tap.name,
            actorKind: "tap",
            ip: opts?.ip,
          });
          existing.version = manifest.version;
          pendingIndex.push(indexItemFromManifest(updated.slug, updated.manifest));
          updatedCount++;
          // 已上架内容被新版本替换后回 pending，复检任务同批入队，不静默放行
          await enqueueRecheck(updated.slug, manifest);
        } catch {
          failedWrite += 1;
        }
      } else {
        skippedDuplicate += 1;
      }

      await opts?.onProgress?.(processedCount, items.length);
      sinceRenew++;
      if (sinceRenew >= 50) {
        sinceRenew = 0;
        const renewed = await ctx.repo.renewPluginTapSync(tapId, lease, TAP_SYNC_LEASE_MS);
        if (renewed === null) {
          // 租约已易手：停手，本次计数不收尾（新持有者会重新同步计数）
          throw new TapSyncError("busy", "该订阅源正在同步中，请稍后再试");
        }
        lease = renewed;
      }
    }
    await indexPluginsBatch(ctx, pendingIndex);
  } catch (err) {
    await ctx.repo.releasePluginTapSync(tapId, lease).catch(() => {
      /* 释放租约失败可吞：原错误马上要抛给调用方，租约到期后会被 CAS 自然回收，
         这里再抛只会盖掉真正的失败原因。 */
    });
    if (err instanceof TapSyncError) throw err;
    throw new TapSyncError("fetch_failed", `获取订阅源失败: ${err instanceof Error ? err.message : String(err)}`);
  }

  const lastSyncedAt = Date.now();
  const pluginCount = importedCount + updatedCount + skippedDuplicate;
  await ctx.repo.finishPluginTapSync(tapId, lease, { pluginCount, lastSyncedAt });
  const fresh = (await ctx.repo.getPluginTap(tapId)) ?? {
    ...tap,
    pluginCount,
    lastSyncedAt,
    updatedAt: lastSyncedAt,
  };

  return {
    ok: true,
    cancelled,
    fetchedCount,
    processedCount,
    importedCount,
    updatedCount,
    skippedDuplicate,
    rejectedInvalid,
    failedWrite,
    auditEnqueueFailed,
    truncated,
    importCap: MAX_TAP_IMPORT_ITEMS,
    tap: fresh,
  };
}

export interface TapSyncJobSummary {
  total: number;
  synced: number;
  skippedBusy: number;
  failed: number;
  stopped: boolean;
  imported: number;
  updated: number;
}

/**
 * tap_sync 每日任务：遍历 enabled 订阅源逐个走同一同步函数（行租约防与手动同步相撞）。
 * 单源失败只计数不中断整批；停机信号在源与源之间收手。
 */
export async function runTapSyncJob(
  ctx: AppContext,
  run: { shouldStop(): boolean },
): Promise<TapSyncJobSummary> {
  const taps = await ctx.repo.listEnabledPluginTaps();
  const summary: TapSyncJobSummary = {
    total: taps.length,
    synced: 0,
    skippedBusy: 0,
    failed: 0,
    stopped: false,
    imported: 0,
    updated: 0,
  };
  for (const tap of taps) {
    if (run.shouldStop()) {
      summary.stopped = true;
      break;
    }
    try {
      const result = await syncPluginTap(ctx, tap.id);
      summary.synced++;
      summary.imported += result.importedCount;
      summary.updated += result.updatedCount;
    } catch (err) {
      if (err instanceof TapSyncError && err.kind === "busy") {
        summary.skippedBusy++;
      } else {
        summary.failed++;
        console.warn("[navhub-tap-sync] 订阅源同步失败", {
          tapId: tap.id,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
  console.info("[navhub-tap-sync] 每日同步完成", summary);
  return summary;
}

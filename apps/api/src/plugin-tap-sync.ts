/**
 * 订阅源同步的执行体（B3 异步化后路由与任务共用）。
 *
 * 原实现住在 POST /api/plugins/taps/:id/sync 的请求处理器里：拉一次远端清单、
 * 逐条校验导入（上限 500 条）、批量入索引、回写订阅源状态。清单长度来自远端，
 * 单次请求能拖成几分钟，超时/中断会丢一半进度。B3 把它抽到这里，路由只负责
 * 入队（202），真正的同步由 `plugin_tap_sync` 任务在 Runner 里执行。
 *
 * 语义与旧实现逐字一致（只加了三处与执行位置无关的扩展）：
 *  - 扩展 1（进度）：每处理一条调一次 `onProgress(done, total)`，任务侧据此
 *    写 jobs.progress_*，状态端点据此画进度条；
 *  - 扩展 2（取消）：每条处理前调一次 `shouldStop()`，成立即停手并返回
 *    `cancelled: true`——已导入的保留（取消 ≠ 撤销），未开始的不写；
 *    订阅源状态仍按已处理的部分回写（lastSyncedAt / pluginCount 如实反映
 *    落地数，不谎报全量）；
 *  - 扩展 3（错误形态）：远端拉取/解析失败在旧实现里是 400 响应；任务里没有
 *    响应可回，改为抛错——Runner 落 failed 终态，error 原文进状态端点。
 *    单条导入失败仍不阻断整批（记 failedWrite），与旧实现一致。
 *
 * 清单上限（`NAVHUB_TAP_IMPORT_MAX`，默认 500）仍是模块级常量：远端输入
 * 必须在本侧有界；测试靠启动前改环境变量压上限（见 tap-sync-import.test.ts）。
 */
import { guardedFetch } from "@navhub/ai";
import { validatePluginManifestWithCatalog } from "@navhub/core";
import type { AppContext } from "./context.ts";

/**
 * 单次订阅源同步最多处理多少条清单条目（NAVHUB_TAP_IMPORT_MAX 可调）。
 * 清单长度来自远端，属于外部输入；处理上限必须在本侧成立。
 */
export const MAX_TAP_IMPORT_ITEMS = Math.max(1, Number(process.env.NAVHUB_TAP_IMPORT_MAX || 500));

export interface PluginTapRecord {
  id: string;
  name: string;
  url: string;
  description?: string;
  lastSyncedAt?: number;
  pluginCount?: number;
  updatedAt?: number;
  [key: string]: unknown;
}

export interface PluginTapSyncResult {
  ok: true;
  fetchedCount: number;
  processedCount: number;
  importedCount: number;
  updatedCount: number;
  skippedDuplicate: number;
  /** 清单校验不通过（缺字段 / 不在目录 / 名称非法） */
  rejectedInvalid: number;
  /** 校验通过但写库失败 */
  failedWrite: number;
  // 清单被处理上限截断时必须说出来：否则调用方看到 importedCount 远小于
  // fetchedCount 会以为订阅源里都是重复项。
  truncated: boolean;
  importCap: number;
  tap: PluginTapRecord;
}

export interface RunPluginTapSyncOptions {
  tapId: string;
  ip?: string | null;
  /** 每处理一条调用一次（done 从 1 开始，total 为本轮待处理条数） */
  onProgress?: (done: number, total: number) => Promise<void> | void;
  /** 下一条处理前该不该收手（取消/预算到点） */
  shouldStop?: () => boolean;
}

export async function runPluginTapSync(
  ctx: AppContext,
  opts: RunPluginTapSyncOptions,
): Promise<{ result: PluginTapSyncResult; cancelled: boolean }> {
  const taps = (await ctx.repo.getSystemState<PluginTapRecord[]>("plugins:taps")) ?? [];
  const targetTap = taps.find((t) => t.id === opts.tapId);
  if (!targetTap) {
    throw new Error("订阅源不存在");
  }

  let fetchedCount = 0;
  let processedCount = 0;
  let importedCount = 0;
  const updatedCount = 0;
  let skippedDuplicate = 0;
  let rejectedInvalid = 0;
  let failedWrite = 0;
  let truncated = false;
  let cancelled = false;

  const res = await guardedFetch(targetTap.url, { timeoutMs: 8000 });
  if (res.status !== 200) {
    throw new Error(`订阅源响应异常 (HTTP ${res.status})`);
  }
  let data: unknown;
  try {
    data = JSON.parse(res.body);
  } catch {
    // 200 但正文不是 JSON（远端回了 HTML 错误页/门户页等）：原始 SyntaxError
    // 是英文引擎文案，进状态端点与 toast 后管理员无从判断，换成人话原因。
    throw new Error("订阅源清单不是有效的 JSON（远端返回了非 JSON 内容，请检查订阅源链接）");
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
  truncated = pluginList.length > items.length;

  const existingRows = await ctx.repo.raw("SELECT name FROM plugins");
  const existingNames = new Set<string>(
    existingRows.map((r: Record<string, any>) => String(r.name)),
  );

  for (const item of items) {
    if (opts.shouldStop?.()) {
      cancelled = true;
      break;
    }
    processedCount++;
    const validated = validatePluginManifestWithCatalog(item);
    // 每一条被跳过的原因都要计数：以前 continue 什么都不留，
    // 管理员只看到「发现 40 个、导入 3 个」，无从判断剩下 37 个是重复、不合规还是写库失败。
    if (!validated.ok) {
      rejectedInvalid += 1;
      await opts.onProgress?.(processedCount, items.length);
      continue;
    }
    if (existingNames.has(validated.manifest.name)) {
      skippedDuplicate += 1;
      await opts.onProgress?.(processedCount, items.length);
      continue;
    }

    try {
      // P0-1：远程订阅源清单未经平台审核不得直达上架。
      // 导入默认 pending 且不建检索索引，等管理员审核或系统模型
      // 审计通过后再上架（旧实现 status:"published" 直接绕过审核）。
      await ctx.repo.createPlugin(
        {
          manifest: validated.manifest,
          author: validated.manifest.author || targetTap.name,
          authorKind: "tap",
          source: "tap",
          status: "pending",
        },
        {
          actor: targetTap.name,
          actorKind: "tap",
          ip: opts.ip ?? undefined,
        },
      );
      // 同一份清单里的重名也要挡住（原来靠每次都查库才碰巧挡住）
      existingNames.add(validated.manifest.name);
      importedCount++;
    } catch {
      // 单条导入失败不阻断整批，但条数必须报出来
      failedWrite += 1;
    }
    await opts.onProgress?.(processedCount, items.length);
  }
  targetTap.lastSyncedAt = Date.now();
  targetTap.pluginCount = importedCount + skippedDuplicate;
  targetTap.updatedAt = Date.now();
  await ctx.repo.setSystemState("plugins:taps", taps);

  return {
    result: {
      ok: true,
      fetchedCount,
      processedCount,
      importedCount,
      updatedCount,
      skippedDuplicate,
      rejectedInvalid,
      failedWrite,
      truncated,
      importCap: MAX_TAP_IMPORT_ITEMS,
      tap: targetTap,
    },
    cancelled,
  };
}

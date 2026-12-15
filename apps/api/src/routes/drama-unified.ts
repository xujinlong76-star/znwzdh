/**
 * 短剧统一数据只读接口：
 *  - GET /api/drama/unified   dramas.unified.json 清洗产物
 *
 * 数据来源（M1 起）：drama_unified_refresh 任务每日由 DB 快照
 * （开播日历 + 真榜单）+ 热门剧静态文件重生成统一快照，写入数据卷
 * dist/dramas.unified.json；本路由优先读数据卷文件，任务尚未首跑时
 * 回退仓库提交的基线文件（路径解析见 drama/unified-path.ts，读写
 * 共用同一解析，避免任务写新文件、页面读旧文件）。前端只消费统一
 * JSON；三路原始路由保留作回退/调试。
 *
 * 口径：
 *  - snapshotDate 是数据日期（两路快照 fetchedAt 较旧者），
 *    generatedAt 是生成时刻；两者与两路 fetchedAt 一并透传，
 *    页面徽章据此如实标注，不把陈旧数据标成今日快照；
 *  - 逐候选尝试解析：数据卷文件损坏/格式异常时回退仓库基线，
 *    全部候选失败才返回 status "empty"、items []，不编数据、不抛 500。
 */
import { existsSync, readFileSync } from "node:fs";
import type { FastifyPluginAsync } from "fastify";
import type { AppContext } from "../context.ts";
import {
  resolveDramaUnifiedReadPath,
  resolveDramaUnifiedReadPaths,
} from "../drama/unified-path.ts";

/** 统一快照读取路径（数据卷优先、仓库基线回退）；不存在返回 null。 */
export function resolveDramaUnifiedPath(sqlitePath = "./data/navhub.db"): string | null {
  return resolveDramaUnifiedReadPath(sqlitePath);
}

interface UnifiedFile {
  snapshotDate?: unknown;
  generatedAt?: unknown;
  calendarFetchedAt?: unknown;
  rankingsFetchedAt?: unknown;
  total?: unknown;
  items?: unknown;
}

/**
 * 解析统一快照文件内容：items 必须是非空数组才算可用。
 * 可解析但 items 为空的文件同样视为坏文件（任务永不写空文件，
 * 空文件只可能是损坏/截断），继续回退下一候选，不遮蔽基线。
 */
export function parseUnifiedFileContent(text: string): UnifiedFile | null {
  try {
    const parsed = JSON.parse(text) as UnifiedFile;
    return Array.isArray(parsed.items) && parsed.items.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function readUnifiedFile(filePath: string): UnifiedFile | null {
  try {
    return parseUnifiedFileContent(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export const dramaUnifiedRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;
  app.get(
    "/api/drama/unified",
    { config: { scope: "public", cache: { maxAge: 300, etag: true } } },
    async () => {
      // 1. 优先尝试从 system_states 读取最新快照 (P1-1 修复)
      const DRAMA_UNIFIED_SNAPSHOT_KEY = "drama:unified:snapshot";
      try {
        const snapshot = await ctx.repo.getSystemState<{
          snapshotDate?: string;
          total?: number;
          items?: unknown[];
        }>(DRAMA_UNIFIED_SNAPSHOT_KEY);

        if (snapshot && Array.isArray(snapshot.items) && snapshot.items.length > 0) {
          return {
            ok: true as const,
            status: "ok" as const,
            snapshotDate: snapshot.snapshotDate || null,
            generatedAt: null,
            calendarFetchedAt: null,
            rankingsFetchedAt: null,
            total: snapshot.total ?? snapshot.items.length,
            items: snapshot.items,
          };
        }
      } catch (err) {
        // 容错：读取 DB 失败时不阻塞，继续尝试读取文件
      }

      // 2. 回退到读取构建产物静态文件：数据卷优先、仓库基线兜底，逐候选校验非空 items
      const candidates = resolveDramaUnifiedReadPaths(ctx.config.sqlitePath).filter((p) =>
        existsSync(p),
      );
      if (candidates.length === 0) {
        return {
          ok: true as const,
          status: "empty" as const,
          snapshotDate: null,
          generatedAt: null,
          calendarFetchedAt: null,
          rankingsFetchedAt: null,
          total: 0,
          items: [],
          error: "找不到 dramas.unified.json（清洗尚未产出）",
        };
      }
      let lastError = "dramas.unified.json 格式异常（items 不是数组）";
      for (const filePath of candidates) {
        const parsed = readUnifiedFile(filePath);
        if (!parsed) continue;
        const items = parsed.items as unknown[];
        return {
          ok: true as const,
          status: "ok" as const,
          snapshotDate: typeof parsed.snapshotDate === "string" ? parsed.snapshotDate : null,
          generatedAt: typeof parsed.generatedAt === "string" ? parsed.generatedAt : null,
          calendarFetchedAt:
            typeof parsed.calendarFetchedAt === "number" ? parsed.calendarFetchedAt : null,
          rankingsFetchedAt:
            typeof parsed.rankingsFetchedAt === "number" ? parsed.rankingsFetchedAt : null,
          total: typeof parsed.total === "number" ? parsed.total : items.length,
          items,
        };
      }
      return {
        ok: true as const,
        status: "empty" as const,
        snapshotDate: null,
        generatedAt: null,
        calendarFetchedAt: null,
        rankingsFetchedAt: null,
        total: 0,
        items: [],
        error: lastError,
      };
    },
  );
};

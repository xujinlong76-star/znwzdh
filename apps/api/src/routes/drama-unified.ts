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
 *  - 文件存在且 JSON 合法 → 原样返回文件内容（{ snapshotDate, total, items }），
 *    外加 ok:true；
 *  - 文件缺失或 JSON 损坏 → 返回 status "empty"、items []，不编数据、不抛 500。
 */
import { readFileSync } from "node:fs";
import type { FastifyPluginAsync } from "fastify";
import type { AppContext } from "../context.ts";
import { resolveDramaUnifiedReadPath } from "../drama/unified-path.ts";

/** 统一快照读取路径（数据卷优先、仓库基线回退）；不存在返回 null。 */
export function resolveDramaUnifiedPath(sqlitePath = "./data/navhub.db"): string | null {
  return resolveDramaUnifiedReadPath(sqlitePath);
}

export const dramaUnifiedRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;
  app.get(
    "/api/drama/unified",
    { config: { scope: "public", cache: { maxAge: 300, etag: true } } },
    async () => {
      const filePath = resolveDramaUnifiedPath(ctx.config.sqlitePath);
      if (!filePath) {
        return {
          ok: true as const,
          status: "empty" as const,
          snapshotDate: null,
          total: 0,
          items: [],
          error: "找不到 dramas.unified.json（清洗尚未产出）",
        };
      }
      try {
        const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
          snapshotDate?: unknown;
          total?: unknown;
          items?: unknown;
        };
        if (!Array.isArray(parsed.items)) {
          return {
            ok: true as const,
            status: "empty" as const,
            snapshotDate: null,
            total: 0,
            items: [],
            error: "dramas.unified.json 格式异常（items 不是数组）",
          };
        }
        return {
          ok: true as const,
          status: "ok" as const,
          snapshotDate: typeof parsed.snapshotDate === "string" ? parsed.snapshotDate : null,
          total: typeof parsed.total === "number" ? parsed.total : parsed.items.length,
          items: parsed.items,
        };
      } catch (error) {
        return {
          ok: true as const,
          status: "empty" as const,
          snapshotDate: null,
          total: 0,
          items: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );
};

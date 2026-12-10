/**
 * 短剧统一数据只读接口：
 *  - GET /api/drama/unified   构建时清洗产物 data/dist/dramas.unified.json
 *
 * 接线（P0-0，侦察报告裁决 1/5）：新增路由直接读仓库里提交的
 * dramas.unified.json 文件（与 drama-featured.json 静态文件同一模式），
 * 不写 DB、不新增快照键。前端只消费统一 JSON；三路原始路由保留作回退/调试。
 *
 * 口径：
 *  - 文件存在且 JSON 合法 → 原样返回文件内容（{ snapshotDate, total, items }），
 *    外加 ok:true；
 *  - 文件缺失或 JSON 损坏 → 返回 status "empty"、items []，不编数据、不抛 500。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyPluginAsync } from "fastify";
import type { AppContext } from "../context.ts";

const UNIFIED_REL_PATH = "data/dist/dramas.unified.json";

/** 按 NAVHUB_REPO_ROOT、工作目录、本模块位置依次找数据文件，不存在返回 null。 */
export function resolveDramaUnifiedPath(): string | null {
  const candidates: string[] = [];
  const envRoot = process.env.NAVHUB_REPO_ROOT;
  if (envRoot) candidates.push(join(envRoot, UNIFIED_REL_PATH));
  let dir = resolve(process.cwd());
  for (let i = 0; i < 6; i++) {
    candidates.push(join(dir, UNIFIED_REL_PATH));
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  candidates.push(join(dirname(fileURLToPath(import.meta.url)), "../../", UNIFIED_REL_PATH));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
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

        if (snapshot && Array.isArray(snapshot.items)) {
          return {
            ok: true as const,
            status: "ok" as const,
            snapshotDate: snapshot.snapshotDate || null,
            total: snapshot.total ?? snapshot.items.length,
            items: snapshot.items,
          };
        }
      } catch (err) {
        // 容错：读取 DB 失败时不阻塞，继续尝试读取文件
      }

      // 2. 回退到读取构建产物静态文件
      const filePath = resolveDramaUnifiedPath();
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

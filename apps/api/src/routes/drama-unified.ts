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
  sources?: unknown;
}

export interface DramaSourceAttribution {
  kind: "rankings" | "calendar";
  name: string;
  url: string;
}

/**
 * 来源标注净化（PR1）：快照文件可被外部写入，sources 逐条校验——
 * kind 只认 rankings/calendar，name/url 非空字符串，url 可解析且
 * https 且 host=www.soduanju.com；不合规丢弃，上限 8 条，全丢弃
 * 或旧快照缺失时返回 undefined（路由省略字段，前端回落常量，
 * 不编造接口值）。
 */
export function sanitizeDramaSources(
  raw: unknown,
): DramaSourceAttribution[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: DramaSourceAttribution[] = [];
  for (const entry of raw) {
    if (out.length >= 8) break;
    if (!entry || typeof entry !== "object") continue;
    const { kind, name, url } = entry as Record<string, unknown>;
    if (kind !== "rankings" && kind !== "calendar") continue;
    if (typeof name !== "string" || typeof url !== "string") continue;
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (!trimmedName || !trimmedUrl) continue;
    let parsed: URL;
    try {
      parsed = new URL(trimmedUrl);
    } catch {
      continue;
    }
    if (parsed.protocol !== "https:" || parsed.hostname !== "www.soduanju.com") {
      continue;
    }
    out.push({ kind, name: trimmedName, url: trimmedUrl });
  }
  return out.length > 0 ? out : undefined;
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
        const sources = sanitizeDramaSources(parsed.sources);
        return {
          ok: true as const,
          status: "ok" as const,
          ...(sources ? { sources } : {}),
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

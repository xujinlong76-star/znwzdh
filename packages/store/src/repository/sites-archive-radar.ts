/**
 * 站点离线存档、雷达记录与按标签相似站点
 * （从 repository/sites.ts 拆出，文件行数棘轮真实拆分；逻辑原样移动，
 * sites.ts 转出保持 repository.ts 命名空间口径）。
 */
import { randomUUID } from "node:crypto";
import type { Repository } from "../repository.ts";
import type { Site, SiteOfflineArchive } from "@navhub/core";
import type { SiteRadarRecord } from "./records.ts";

export async function saveSiteArchive(repo: Repository, archive: SiteOfflineArchive): Promise<void> {
  const id = randomUUID();
  const tagsJson = JSON.stringify(archive.tags || []);
  const nowTs = Date.now();
  await repo.run(
    `INSERT INTO site_archives (id, site_id, title, url, excerpt, read_time_minutes, html_content, byte_size, tags, captured_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      archive.siteId,
      archive.title,
      archive.url,
      archive.excerpt || "",
      archive.readTimeMinutes || 1,
      archive.htmlContent,
      archive.byteSize || Buffer.byteLength(archive.htmlContent, "utf8"),
      tagsJson,
      archive.capturedAt || nowTs,
      nowTs,
    ]
  );
}

// 取某站点最新一条离线归档；没有返回 null
export async function getLatestSiteArchive(repo: Repository, siteId: string): Promise<SiteOfflineArchive | null> {
  const rows = await repo.raw(
    `SELECT * FROM site_archives WHERE site_id = ? ORDER BY captured_at DESC LIMIT 1`,
    [siteId]
  );
  if (!rows || rows.length === 0) return null;
  const r = rows[0];
  if (!r) return null;
  let tags: string[] = [];
  try {
    tags = typeof r.tags === "string" ? JSON.parse(r.tags) : (r.tags || []);
  } catch {
    tags = [];
  }
  return {
    siteId: String(r.site_id),
    title: String(r.title),
    url: String(r.url),
    capturedAt: Number(r.captured_at),
    excerpt: String(r.excerpt || ""),
    readTimeMinutes: Number(r.read_time_minutes || 1),
    htmlContent: String(r.html_content),
    byteSize: Number(r.byte_size || 0),
    tags,
  };
}

/**
 * 读取站点 AI 透视结果。
 *
 * 命中条件有两个，任一不满足就返回 null 让调用方重算：
 *  - `expectedModel`：换了模型还继续供旧文案，界面里没有任何入口能纠正它；
 *  - `expectedSrc`：透视结论是整段提示词的函数（标题/网址/描述/标签/属性/同分类候选），
 *    站点被自动富化改写描述或挪了分类之后，旧结论描述的是已经不存在的那个站点。
 * 两者都写在 payload 的信封里，因此不需要给表加列（老库里已经是 IF NOT EXISTS 建表，加列要走迁移）。
 */
export async function getSiteRadar(
  repo: Repository,
  siteId: string,
  expectedModel: string,
  expectedSrc: string
): Promise<SiteRadarRecord | null> {
  const rows = await repo.raw(
    `SELECT payload, model, updated_at FROM site_radar WHERE site_id = ? LIMIT 1`,
    [siteId]
  );
  const r = rows?.[0];
  if (!r || String(r.model) !== expectedModel) return null;
  let env: unknown;
  try {
    env = JSON.parse(String(r.payload));
  } catch {
    // 存量 JSON 坏掉（历史上被截断/手工改库）：当成没有，让调用方重算并覆盖
    return null;
  }
  // 没有信封（早先落库的裸透视对象）同样按未命中处理：宁可重算一次，也不放行一个无法判据的结论
  const { radar, src } = (env ?? {}) as { radar?: unknown; src?: unknown };
  if (!radar || String(src) !== expectedSrc) return null;
  return {
    radar,
    model: String(r.model),
    updatedAt: Number(r.updated_at),
  };
}

/** 落库一次真实的大模型产出；降级兜底文案不允许走这里（见 SiteRadarRecord）。 */
export async function saveSiteRadar(
  repo: Repository,
  siteId: string,
  radar: unknown,
  model: string,
  src: string
): Promise<void> {
  await repo.run(
    `INSERT INTO site_radar (site_id, payload, model, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (site_id) DO UPDATE SET
       payload = excluded.payload, model = excluded.model, updated_at = excluded.updated_at`,
    [siteId, JSON.stringify({ radar, src }), model, Date.now()]
  );
}




/**
 * 基于共享标签发现相似站点（详情页推荐增强）。
 *
 * 为什么基于标签而不是单纯同分类：
 * 1. 同一分类（如「开发工具」）可能有几十上百站点，单纯按分类取排序无法体现主题紧密性；
 * 2. 共享标签（如「React」+「状态管理」）具有极强的语义指向，两个站点重合标签越多，相似度越高；
 * 3. 纯 SQL 基于 site_tags 聚合，只计算存活站点（deleted_at IS NULL AND enabled AND status = 'active'），
 *    性能高且不依赖外部服务。若无共现标签或站点无标签，返回空数组由调用方回退至分类树。
 */
export async function listSimilarSitesByTags(
  repo: Repository,
  siteId: string,
  limit = 6,
): Promise<Site[]> {
  const cap = Math.max(1, Math.min(24, Math.trunc(limit)));
  const rows = await repo.raw(
    `SELECT s.id, COUNT(DISTINCT st2.tag_id) AS shared_tags_count
       FROM site_tags st1
       JOIN site_tags st2 ON st2.tag_id = st1.tag_id AND st2.site_id <> st1.site_id
       JOIN sites s ON s.id = st2.site_id
         AND s.deleted_at IS NULL AND s.enabled = ? AND s.status = 'active'
      WHERE st1.site_id = ?
      GROUP BY s.id
     HAVING COUNT(DISTINCT st2.tag_id) >= 1
      ORDER BY shared_tags_count DESC, s.sort ASC, s.created_at DESC
      LIMIT ?`,
    [true, siteId, cap],
  );

  if (!rows || rows.length === 0) return [];
  const siteIds = rows.map((r) => String(r.id));
  const sitesMap = await repo.getSitesByIds(siteIds);
  const out: Site[] = [];
  for (const id of siteIds) {
    const s = sitesMap.get(id);
    if (s && s.status === 'active') out.push(s);
  }
  return out;
}

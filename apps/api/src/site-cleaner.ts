/**
 * 站点描述脏数据清洗、标题自复述剥离、增量内容哈希与 512 维混合平替检索辅助。
 *
 * 与仓库真实存储口径对齐：
 *   - 站点表 `sites`（title / description / category_id / status / popularity_score / health_ok / http_status / health_error / deleted_at）
 *   - 向量持久层 `embeddings`（512 维 BGE Float32 BLOB）
 *   - 向量索引层 `SqliteVecStore`（`sites_vec` vec0 虚表，512 维 L2→余弦换算）
 */
import { createHash } from "node:crypto";
import type { SqliteVecStore } from "@navhub/store";

export const SITE_VECTOR_DIM = 512;
export const DEFAULT_MIN_SIMILARITY = 0.45;

export type SiteCleanHealthStatus = "ok" | "anti_crawl_403" | "dead";

export interface RawSiteRecord {
  id: string;
  title: string;
  url: string;
  description?: string | null;
  categoryId: string;
  categoryName?: string | null;
  tags?: string[];
  status?: string;
  healthStatus?: SiteCleanHealthStatus;
  embeddingHash?: string | null;
}

export interface CleanedSiteRecord {
  id: string;
  cleanDescription: string;
  descriptionChanged: boolean;
  healthStatus: SiteCleanHealthStatus;
  healthChanged: boolean;
  quarantined: boolean;
  embeddingInput: string | null;
  contentHash: string | null;
  needsReembed: boolean;
}

const ANTI_CRAWL_PATTERNS: RegExp[] = [
  /疑似反爬/i,
  /\bhttp\s*403\b/i,
  /\b403\s+forbidden\b/i,
  /just\s+a\s+moment\.{0,3}.*(javascript|cookies)/i,
  /attention\s+required!?\s*\|\s*cloudflare/i,
  /checking\s+your\s+browser\s+before\s+accessing/i,
  /access\s+denied\s*[-–|·]\s*(cloudflare|akamai|waf|nginx)/i,
  /enable\s+javascript\s+and\s+cookies\s+to\s+continue/i,
];

const DEAD_SITE_PATTERNS: RegExp[] = [
  /\bhttp\s*(404|410|500|502|503|504)\b/i,
  /\b(404\s+not\s+found|502\s+bad\s+gateway|503\s+service\s+unavailable|504\s+gateway\s+timeout)\b/i,
  /(站点已关闭|网站已停止服务|域名已过期|源站无响应|无法访问此网站)/i,
];

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripHtmlAndWhitespace(input: string): string {
  return input
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 剥离描述开头重复出现的站点名称与常见分隔符（如 `AdBuddy 腾讯营销...` / `CC Switch：跨平台...`）。
 * 若剥离后剩余内容少于 4 个字符，则保留清洗后的原文以避免信息丢失。
 */
export function stripTitleRepetition(title: string, description: string | null | undefined): string {
  const cleaned = stripHtmlAndWhitespace(description ?? "");
  if (!cleaned) return "";

  const cleanTitle = stripHtmlAndWhitespace(title);
  if (!cleanTitle) return cleaned;

  const escaped = escapeRegExp(cleanTitle);
  // 允许标题后跟空白、冒号、破折号、竖线、中点、斜杠等常见分隔符
  const prefixPattern = new RegExp(`^${escaped}(?:[\\s:：\\-—–·|｜/／,，、]+)`, "i");
  let stripped = cleaned.replace(prefixPattern, "").trim();

  // 若剥离标题后以孤立系动词「是 / 为」开头（排除介词结构「为…提供/打造/构建…」），一并平滑去掉
  if (stripped !== cleaned) {
    if (/^是\s*/.test(stripped)) {
      stripped = stripped.replace(/^是\s*/, "").trim();
    } else if (/^为\s*/.test(stripped) && !/^为[^，。；]{1,18}(?:提供|打造|带来|赋予|构建)/.test(stripped)) {
      stripped = stripped.replace(/^为\s*/, "").trim();
    }
  }

  if (stripped.length < 4) {
    return cleaned;
  }
  return stripped;
}

/**
 * 识别描述中泄漏的爬虫状态 / HTTP 报错文案。
 */
export function detectDirtyDescriptionHealth(description: string | null | undefined): SiteCleanHealthStatus {
  const text = stripHtmlAndWhitespace(description ?? "");
  if (!text) return "ok";

  for (const re of ANTI_CRAWL_PATTERNS) {
    if (re.test(text)) return "anti_crawl_403";
  }
  for (const re of DEAD_SITE_PATTERNS) {
    if (re.test(text)) return "dead";
  }
  return "ok";
}

/**
 * 清洗单条站点记录并计算标准化 Embedding 语料与 32 位增量内容哈希。
 */
export function cleanSiteRecord(raw: RawSiteRecord): CleanedSiteRecord {
  const prevDesc = raw.description ?? "";
  const prevHealth: SiteCleanHealthStatus = raw.healthStatus ?? "ok";
  const detectedHealth = detectDirtyDescriptionHealth(prevDesc);

  if (detectedHealth !== "ok") {
    return {
      id: raw.id,
      cleanDescription: "",
      descriptionChanged: prevDesc !== "",
      healthStatus: detectedHealth,
      healthChanged: prevHealth !== detectedHealth,
      quarantined: true,
      embeddingInput: null,
      contentHash: null,
      needsReembed: false,
    };
  }

  const cleanDescription = stripTitleRepetition(raw.title, prevDesc);
  const descriptionChanged = cleanDescription !== prevDesc.trim();
  const status = raw.status ?? "active";

  if (status !== "active") {
    return {
      id: raw.id,
      cleanDescription,
      descriptionChanged,
      healthStatus: prevHealth,
      healthChanged: false,
      quarantined: true,
      embeddingInput: null,
      contentHash: null,
      needsReembed: false,
    };
  }

  const tagList = (raw.tags ?? []).map((t) => t.trim()).filter(Boolean);
  const parts = [
    raw.categoryName?.trim() || raw.categoryId.trim(),
    raw.title.trim(),
    tagList.length > 0 ? tagList.join(", ") : "",
    cleanDescription,
  ].filter(Boolean);

  const embeddingInput = parts.join(" | ");
  const contentHash = createHash("sha256").update(embeddingInput, "utf8").digest("hex").slice(0, 32);

  return {
    id: raw.id,
    cleanDescription,
    descriptionChanged,
    healthStatus: "ok",
    healthChanged: prevHealth !== "ok",
    quarantined: false,
    embeddingInput,
    contentHash,
    needsReembed: contentHash !== (raw.embeddingHash ?? null),
  };
}

export interface SqliteSiteRowForAlts {
  id: string;
  title: string;
  url: string;
  description: string | null;
  category_id: string;
  popularity_score: number;
  status: string;
  health_ok: number | null;
  http_status: number | null;
  health_error: string | null;
  deleted_at: number | null;
}

export interface HybridAlternativeHit {
  id: string;
  title: string;
  url: string;
  description: string | null;
  categoryId: string;
  similarityScore: number | null;
  hybridScore: number;
  sameCategory: boolean;
}

export interface HybridAlternativesResult {
  siteId: string;
  strategy: "vector_hybrid" | "category_fallback";
  alternatives: HybridAlternativeHit[];
}

export interface SqliteReaderLike {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
}

function isHealthyPublicRow(row: SqliteSiteRowForAlts): boolean {
  if (row.deleted_at !== null && row.deleted_at !== undefined) return false;
  if (row.status !== "active") return false;
  if (row.health_ok === 0) return false;
  if (row.http_status === 403 || row.http_status === 404 || row.http_status === 410) return false;
  if (row.health_error && /^(anti_crawl_403|dead)$/i.test(row.health_error.trim())) return false;
  return detectDirtyDescriptionHealth(row.description) === "ok";
}

function normalizePopularity(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  // 兼容 0..1 与 0..100 两种热度分口径
  return raw > 1 ? Math.min(1, raw / 100) : Math.min(1, raw);
}

/**
 * 基于真实 SQLite `sites` + `embeddings` + `SqliteVecStore` (`sites_vec`) 的 Top-N 混合平替检索：
 *   - 有向量时：vec0 KNN 召回 → 过滤自身 / 非 active / 软删 / 403 或脏健康状态 / 低于 minSimilarity 阈值
 *     → 按 `0.80 * similarity + 0.12 * sameCategory + 0.08 * popularity` 重排；
 *   - 无向量时：降级为同分类按热度排序兜底（仍过滤 403 / 非 active / 软删）。
 */
export async function findTopHybridAlternatives(opts: {
  db: SqliteReaderLike;
  vecStore: SqliteVecStore;
  siteId: string;
  limit?: number;
  minSimilarity?: number;
}): Promise<HybridAlternativesResult | null> {
  const { db, vecStore, siteId, limit = 5, minSimilarity = DEFAULT_MIN_SIMILARITY } = opts;

  const target = db
    .prepare(
      `SELECT id, title, url, description, category_id, popularity_score, status, health_ok, http_status, health_error, deleted_at
       FROM sites WHERE id = ?`,
    )
    .get(siteId) as SqliteSiteRowForAlts | undefined;

  if (!target) return null;

  const embRow = db
    .prepare(`SELECT vector FROM embeddings WHERE site_id = ?`)
    .get(siteId) as { vector: Buffer | Uint8Array | null } | undefined;

  if (embRow?.vector) {
    const bytes = embRow.vector instanceof Uint8Array ? embRow.vector : Buffer.from(embRow.vector);
    const copy = Buffer.from(bytes);
    const queryVec = new Float32Array(copy.buffer, copy.byteOffset, Math.floor(copy.byteLength / 4));
    const matches = await vecStore.search(queryVec, Math.max(limit * 6, 30));

    const scored: HybridAlternativeHit[] = [];
    const siteStmt = db.prepare(
      `SELECT id, title, url, description, category_id, popularity_score, status, health_ok, http_status, health_error, deleted_at
       FROM sites WHERE id = ?`,
    );

    for (const m of matches) {
      if (m.siteId === siteId) continue;
      if (m.similarity < minSimilarity) continue;

      const row = siteStmt.get(m.siteId) as SqliteSiteRowForAlts | undefined;
      if (!row || !isHealthyPublicRow(row)) continue;

      const sameCategory = row.category_id === target.category_id;
      const pop = normalizePopularity(row.popularity_score);
      const hybridScore = Number((m.similarity * 0.8 + (sameCategory ? 0.12 : 0) + pop * 0.08).toFixed(6));

      scored.push({
        id: row.id,
        title: row.title,
        url: row.url,
        description: row.description,
        categoryId: row.category_id,
        similarityScore: Number(m.similarity.toFixed(6)),
        hybridScore,
        sameCategory,
      });
    }

    scored.sort((a, b) => b.hybridScore - a.hybridScore || a.id.localeCompare(b.id));
    return {
      siteId,
      strategy: "vector_hybrid",
      alternatives: scored.slice(0, limit),
    };
  }

  // 无向量兜底：同分类按热度降序，排除自身与不健康站点
  const fallbackRows = db
    .prepare(
      `SELECT id, title, url, description, category_id, popularity_score, status, health_ok, http_status, health_error, deleted_at
       FROM sites
       WHERE category_id = ? AND id != ?
       ORDER BY popularity_score DESC, id ASC
       LIMIT ?`,
    )
    .all(target.category_id, siteId, Math.max(limit * 4, 20)) as SqliteSiteRowForAlts[];

  const alternatives: HybridAlternativeHit[] = [];
  for (const row of fallbackRows) {
    if (!isHealthyPublicRow(row)) continue;
    const pop = normalizePopularity(row.popularity_score);
    alternatives.push({
      id: row.id,
      title: row.title,
      url: row.url,
      description: row.description,
      categoryId: row.category_id,
      similarityScore: null,
      hybridScore: Number(pop.toFixed(6)),
      sameCategory: true,
    });
    if (alternatives.length >= limit) break;
  }

  return {
    siteId,
    strategy: "category_fallback",
    alternatives,
  };
}

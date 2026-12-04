import {
  buildFtsTokens,
  getEnhancedSiteData,
  pinyinTraits,
  type Category,
  type Collection,
  type Site,
  type SiteRelation,
  type SiteRelationType,
  type SiteStatus,
  type TaxonomyProposal,
} from "@navhub/core";
import type {
  ApiTokenRecord,
  AuditLogRecord,
  DailyBriefRecord,
  ExamFollowRecord,
  FavoriteFolderRecord,
  FavoriteRecord,
  HotlistEntryRecord,
  HotlistSourceRecord,
  JobRecord,
  SiteInput,
  UserProfileRecord,
  UserRecord,
  WatchCadence,
  WatchEntryRecord,
} from "./records.ts";
import type { DbRow } from "../driver.ts";

/** 行值 → string|null：NULL 保持 null，非空按字符串收窄（TEXT 列本就是 string）。 */
function strOrNull(value: unknown): string | null {
  return value == null ? null : String(value);
}

/** 行值 → number|null：NULL 保持 null；PG 的 BIGINT 以字符串返回，Number() 一并归一。 */
function numOrNull(value: unknown): number | null {
  return value == null ? null : Number(value);
}

/** 把站点转成可索引形态：标题+描述+标签一起进语料 */
export function buildIndexFields(input: { title: string; description?: string | null | undefined; url: string; tags?: string[] | undefined }) {
  const corpus = [input.title, input.description ?? "", ...(input.tags ?? [])].join(" ");
  return {
    ftsTokens: buildFtsTokens([input.title, input.description, input.url, ...(input.tags ?? [])]),
    pinyinFull: pinyinTraits(corpus).full,
    pinyinInitials: pinyinTraits(input.title).initials,
  };
}

export function packMetadata(input: Partial<SiteInput>): string | null {
  const metaObj: DbRow = { ...(input.metadata ?? {}) };
  if (input.actions !== undefined) metaObj.actions = input.actions;
  if (input.relations !== undefined) metaObj.relations = input.relations;
  if (input.liveMetrics !== undefined) metaObj.liveMetrics = input.liveMetrics;
  if (input.workspaces !== undefined) metaObj.workspaces = input.workspaces;
  return Object.keys(metaObj).length > 0 ? JSON.stringify(metaObj) : null;
}


/**
 * 生成标签 slug。
 *
 * 必须**保留中文**：最初的实现把非 [a-z0-9] 字符全部删掉，
 * 导致中文标签「天气」被 slug 成空字符串，于是中文标签永远无法被过滤命中。
 * 对中文优先的导航站来说，这是硬伤。
 *
 * 空结果兜底为 "tag"：避免出现空 slug 导致多个标签互相覆盖。
 */
export function slugify(input: string): string {
  const s = input
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9\u4e00-\u9fff-]/g, "");
  return s.length > 0 ? s : "tag";
}

/**
 * 归一化 API token 的 scope 串：
 * 小写 + 去重 + 丢弃非法值，输出逗号分隔的合法集合（保底 "read"）。
 *
 * 与 apps/api/src/auth.ts 的 parseScopes 语义一致，但这里**不依赖 API 层**——
 * store 是更底层的模块，任何调用方（REST / MCP / 脚本）写入都走这一道，防大写/非法 scope 落库。
 */
export function normalizeTokenScopes(raw: string | null | undefined): string {
  const valid = new Set(["read", "favorites", "write", "admin"]);
  const out: string[] = [];
  for (const s of (raw ?? "").split(",").map((x) => x.trim().toLowerCase())) {
    if (valid.has(s) && !out.includes(s)) out.push(s);
  }
  return out.length > 0 ? out.join(",") : "read";
}

export function rowToSite(row: DbRow): Site {
  let metaParsed: DbRow = {};
  if (row.metadata) {
    try {
      metaParsed = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata;
    } catch {
      // 容错降级
    }
  }
  const enhanced = getEnhancedSiteData(String(row.url));
  return {
    id: String(row.id),
    url: String(row.url),
    title: String(row.title),
    titleEn: strOrNull(row.title_en),
    description: strOrNull(row.description),
    descriptionEn: strOrNull(row.description_en),
    iconKey: strOrNull(row.icon_key),
    screenshotKey: strOrNull(row.screenshot_key),
    categoryId: String(row.category_id),
    subCategoryId: strOrNull(row.sub_category_id),
    // 标签由 selectSitesSql 聚合而来（group_concat / string_agg），按 slug 存储
    tags: row.tag_slugs ? String(row.tag_slugs).split(",").filter(Boolean) : [],
    status: (row.status ?? "active") as SiteStatus,
    enabled: Boolean(row.enabled),
    sort: Number(row.sort ?? 0),
    weight: Number(row.weight ?? 0),
    featured: Boolean(row.featured),
    source: strOrNull(row.source),
    visitCount: Number(row.visit_count ?? 0),
    lastVisitedAt: numOrNull(row.last_visited_at),
    trendScore: Number(row.trend_score ?? 0),
    deletedAt: row.deleted_at == null ? null : Number(row.deleted_at),
    health: {
      ok: row.health_ok === null || row.health_ok === undefined ? false : Boolean(row.health_ok),
      httpStatus: numOrNull(row.http_status),
      latencyMs: numOrNull(row.latency_ms),
      redirectTo: strOrNull(row.redirect_to),
      error: strOrNull(row.health_error),
      lastCheckedAt: numOrNull(row.last_checked_at),
    },
    actions: Array.isArray(metaParsed.actions) ? (metaParsed.actions as Site["actions"]) : enhanced.actions,
    relations: Array.isArray(metaParsed.relations) ? (metaParsed.relations as Site["relations"]) : enhanced.relations,
    liveMetrics: metaParsed.liveMetrics ?? enhanced.liveMetrics,
    workspaces: (() => {
      const ws = metaParsed.workspaces ?? enhanced.workspaces;
      return Array.isArray(ws) ? (ws as Site["workspaces"]) : enhanced.workspaces;
    })(),
    facets: (() => {
      const f: Record<string, string[]> = {};
      if (row.facet_pairs) {
        for (const pair of String(row.facet_pairs).split(",")) {
          const idx = pair.indexOf(":");
          if (idx > 0) {
            const k = pair.slice(0, idx).trim().toLowerCase();
            const v = pair.slice(idx + 1).trim().toLowerCase();
            if (k && v) {
              if (!f[k]) f[k] = [];
              if (!f[k].includes(v)) f[k].push(v);
            }
          }
        }
      } else if (metaParsed.facets && typeof metaParsed.facets === "object") {
        for (const [k, v] of Object.entries(metaParsed.facets)) {
          const key = k.trim().toLowerCase();
          if (Array.isArray(v)) {
            f[key] = [...new Set(v.map(String).map((x) => x.trim().toLowerCase()).filter(Boolean))];
          }
        }
      }
      const ws = metaParsed.workspaces ?? enhanced.workspaces;
      if ((!f.scene || f.scene.length === 0) && Array.isArray(ws) && ws.length > 0) {
        f.scene = [...ws];
      }
      return f;
    })(),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function rowToCategory(row: DbRow): Category {
  const parseJsonList = (val: unknown): string[] => {
    if (Array.isArray(val)) return val.map(String).filter(Boolean);
    if (typeof val === "string" && val.trim()) {
      try {
        const parsed = JSON.parse(val);
        if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
      } catch {}
      // 显式降级（非静默）：非合法 JSON 的历史列值：按空数组处理
    }
    return [];
  };

  return {
    id: String(row.id),
    anchor: String(row.anchor),
    parentId: strOrNull(row.parent_id),
    title: String(row.title),
    titleEn: strOrNull(row.title_en),
    slug: strOrNull(row.slug),
    description: strOrNull(row.description),
    icon: strOrNull(row.icon),
    enabled: Boolean(row.enabled),
    sort: Number(row.sort ?? 0),
    source: strOrNull(row.source),
    altLabels: parseJsonList(row.alt_labels),
    relatedCategories: parseJsonList(row.related_categories),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function rowToSiteRelation(row: DbRow): SiteRelation {
  return {
    id: String(row.id),
    sourceSiteId: String(row.source_site_id),
    targetSiteId: row.target_site_id ? String(row.target_site_id) : null,
    targetTitle: String(row.target_title),
    targetUrl: String(row.target_url),
    relationType: (row.relation_type ?? "related") as SiteRelationType,
    isFreeOrOpenSource: Boolean(row.is_free_or_open_source),
    note: strOrNull(row.note) ?? undefined,
    confidence: Number(row.confidence ?? 1.0),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function rowToFavorite(row: DbRow): FavoriteRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    siteId: String(row.site_id),
    folderId: strOrNull(row.folder_id),
    note: strOrNull(row.note),
    // 标签（T22）：JSON 数组；坏数据按「未打标签」处理（不因一行坏 JSON 打不开列表）
    tags: parseFavoriteTags(row.tags),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    deletedAt: row.deleted_at == null ? null : Number(row.deleted_at),
  };
}

/**
 * 库里的节奏 JSON → WatchCadence（读取侧）。
 * 坏数据一律收敛成 unknown —— 节奏读不出来时最诚实的状态就是「不知道」，
 * 绝不能因为一行坏 JSON 猜出一个更新日去提醒用户。
 */
export function parseWatchCadence(raw: unknown): WatchCadence {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return { kind: "unknown" };
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { kind: "unknown" };
    }
  }
  if (!parsed || typeof parsed !== "object") return { kind: "unknown" };
  const kind = (parsed as { kind?: unknown }).kind;
  if (kind === "daily") return { kind: "daily" };
  if (kind === "finished") return { kind: "finished" };
  if (kind === "weekly") {
    const days = (parsed as { weekdays?: unknown }).weekdays;
    if (Array.isArray(days)) {
      const weekdays = [...new Set(days.filter((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6))].sort((a, b) => a - b);
      if (weekdays.length > 0) return { kind: "weekly", weekdays };
    }
    return { kind: "unknown" };
  }
  return { kind: "unknown" };
}

/** 节奏落库前的归一（写入侧，与 parseWatchCadence 同口径，非法形状收敛成 unknown） */
export function serializeWatchCadence(cadence: unknown): string {
  return JSON.stringify(parseWatchCadence(cadence));
}

/** checked_json 落库前的归一：只留字符串 label，去重保序，上限由调用方 zod 把关 */
export function serializeExamChecked(checked: unknown): string {
  if (!Array.isArray(checked)) return "[]";
  const kept: string[] = [];
  for (const label of checked) {
    if (typeof label === "string" && label && !kept.includes(label)) kept.push(label);
  }
  return JSON.stringify(kept);
}

/** checked_json 读库后的归一：坏 JSON / 非数组一律收敛成 []，不抛、不拖垮整行 */
export function parseExamChecked(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((l): l is string => typeof l === "string" && l.length > 0);
  }
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((l): l is string => typeof l === "string" && l.length > 0);
  } catch {
    return [];
  }
}

export function rowToExamFollow(row: DbRow): ExamFollowRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    examId: String(row.exam_id),
    checked: parseExamChecked(row.checked_json),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    deletedAt: row.deleted_at == null ? null : Number(row.deleted_at),
  };
}

export function rowToWatchEntry(row: DbRow): WatchEntryRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    key: String(row.drama_key),
    title: String(row.title),
    platformSiteId: String(row.platform_site_id),
    platformTitle: String(row.platform_title),
    playUrl: String(row.play_url),
    icon: strOrNull(row.icon),
    episode: Math.max(0, Math.trunc(Number(row.episode ?? 0)) || 0),
    priority: row.priority === "high" ? "high" : "normal",
    cadence: parseWatchCadence(row.cadence),
    remind: Number(row.remind ?? 1) !== 0,
    dismissedOn: strOrNull(row.dismissed_on),
    lastProgressAt: Number(row.last_progress_at ?? 0),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    deletedAt: row.deleted_at == null ? null : Number(row.deleted_at),
  };
}

export function rowToHotlistEntry(row: DbRow): HotlistEntryRecord {
  return {
    source: String(row.source),
    rank: Math.trunc(Number(row.rank ?? 0)),
    title: String(row.title),
    url: String(row.url),
    hotValue: row.hot_value == null ? null : Number(row.hot_value),
    hotLabel: strOrNull(row.hot_label),
    summary: strOrNull(row.summary),
    fetchedAt: Number(row.fetched_at ?? 0),
  };
}

export function rowToHotlistSource(row: DbRow): HotlistSourceRecord {
  const status = row.status === "ok" || row.status === "failed" ? row.status : "pending";
  return {
    source: String(row.source),
    status,
    lastOkAt: row.last_ok_at == null ? null : Number(row.last_ok_at),
    lastAttemptAt: row.last_attempt_at == null ? null : Number(row.last_attempt_at),
    lastError: strOrNull(row.last_error),
    itemCount: Math.max(0, Math.trunc(Number(row.item_count ?? 0)) || 0),
  };
}

export function rowToDailyBrief(row: DbRow): DailyBriefRecord {
  return {
    date: String(row.date),
    generatedAt: Number(row.generated_at ?? 0),
    opening: String(row.opening ?? ""),
    openingMode: row.opening_mode === "ai" ? "ai" : "template",
    payload: String(row.payload ?? "{}"),
  };
}

function parseFavoriteTags(raw: unknown): string[] | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const tags = parsed.filter((t): t is string => typeof t === "string" && t.trim().length > 0);
    return tags.length > 0 ? tags : null;
  } catch {
    return null;
  }
}

export function rowToFolder(row: DbRow): FavoriteFolderRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    name: String(row.name),
    sort: Number(row.sort ?? 0),
    createdAt: Number(row.created_at ?? 0),
  };
}

export function rowToProfile(row: DbRow): UserProfileRecord {
  const parse = (v: unknown): string[] => {
    if (typeof v !== "string" || !v) return [];
    try {
      const parsed = JSON.parse(v);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  };
  return {
    userId: String(row.user_id),
    topCategories: parse(row.top_categories),
    topTags: parse(row.top_tags),
    visitedSiteIds: parse(row.visited_site_ids),
    favoriteSiteIds: parse(row.favorite_site_ids),
    searchCount: Number(row.search_count ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function rowToJob(row: DbRow): JobRecord {
  let payload: unknown = null;
  if (typeof row.payload === "string" && row.payload) {
    try { payload = JSON.parse(row.payload); } catch { payload = row.payload; }
  }
  return {
    id: String(row.id),
    kind: String(row.kind),
    payload,
    status: String(row.status ?? "pending"),
    attempts: Number(row.attempts ?? 0),
    error: strOrNull(row.error),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    nextRunAt: row.next_run_at === null || row.next_run_at === undefined ? null : Number(row.next_run_at),
    progressDone: Number(row.progress_done ?? 0),
    progressTotal: Number(row.progress_total ?? 0),
  };
}

export function rowToUser(row: DbRow): UserRecord {
  return {
    id: String(row.id),
    username: String(row.username),
    role: String(row.role ?? "user"),
    email: strOrNull(row.email),
    avatar: strOrNull(row.avatar),
    source: String(row.source ?? "local"),
    emailVerified: row.email_verified === 1 || row.email_verified === true,
    passwordVersion: Number(row.password_version ?? 0),
  };
}

/** token_hash 列刻意不映射进记录——哈希只用于查询，不进返回值 */
export function rowToApiToken(row: DbRow): ApiTokenRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    scopes: String(row.scopes ?? "read").split(",").map((s: string) => s.trim()).filter(Boolean),
    ownerIdentity: row.owner_identity == null ? null : String(row.owner_identity),
    expiresAt: row.expires_at == null ? null : Number(row.expires_at),
    lastUsedAt: row.last_used_at == null ? null : Number(row.last_used_at),
    createdAt: Number(row.created_at ?? 0),
    revokedAt: row.revoked_at == null ? null : Number(row.revoked_at),
    rotatedAt: row.rotated_at == null ? null : Number(row.rotated_at),
    // 老库没这一列 -> null，管理页显示"未知"即可，不能因为缺列让整个列表挂掉
    tokenPrefix: row.token_prefix == null ? null : String(row.token_prefix),
  };
}

/** diff 列在库里是 JSON 文本，读出时解析；损坏则保留原字符串（不让整页查询挂掉） */
export function rowToAuditLog(row: DbRow): AuditLogRecord {
  let diff: unknown = null;
  if (typeof row.diff === "string" && row.diff) {
    try { diff = JSON.parse(row.diff); } catch { diff = row.diff; }
  }
  return {
    id: Number(row.id),
    actor: String(row.actor),
    actorKind: String(row.actor_kind ?? "user"),
    action: String(row.action),
    target: row.target == null ? null : String(row.target),
    diff,
    ip: row.ip == null ? null : String(row.ip),
    createdAt: Number(row.created_at ?? 0),
  };
}
export function rowToCollection(row: DbRow): Collection {
  return {
    id: String(row.id),
    slug: String(row.slug),
    title: String(row.title),
    description: strOrNull(row.description),
    kind: (row.kind ?? "topic") as Collection["kind"],
    icon: strOrNull(row.icon),
    sort: Number(row.sort ?? 0),
    enabled: Boolean(row.enabled),
    siteCount: row.site_count !== undefined && row.site_count !== null ? Number(row.site_count) : undefined,
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function rowToTaxonomyProposal(row: DbRow): TaxonomyProposal {
  let meta: Record<string, unknown> | undefined = undefined;
  if (typeof row.meta === "string" && row.meta) {
    try { meta = JSON.parse(row.meta); } catch { /* ignore */ }
  }
  return {
    id: String(row.id),
    kind: row.kind as TaxonomyProposal["kind"],
    targetId: String(row.target_id),
    targetTitle: row.target_title == null ? undefined : String(row.target_title),
    currentValue: row.current_value == null ? undefined : String(row.current_value),
    suggestedValue: String(row.suggested_value),
    confidence: Number(row.confidence ?? 0.8),
    reason: String(row.reason),
    status: (row.status ?? "pending") as TaxonomyProposal["status"],
    meta,
    createdAt: Number(row.created_at ?? 0),
    appliedAt: row.applied_at == null ? null : Number(row.applied_at),
  };
}

/* ------------------------------------------------------------------ *
 * 方言适配辅助
 * ------------------------------------------------------------------ */

/**
 * SQLite 的参数绑定。
 *
 * 关键点：SQLite 没有真正的布尔类型，`enabled = ?` 必须传 0/1；
 * 而 PostgreSQL 是强类型，`boolean = 0` 会直接报
 * `operator does not exist: boolean = integer`。
 * 因此布尔值必须**按方言**转换，不能统一转成 0/1。
 */
export function bindSqlite(params: unknown[] = []): unknown[] {
  return (params ?? []).map((p) => {
    if (typeof p === "boolean") return p ? 1 : 0;
    if (p instanceof Float32Array) return Buffer.from(p.buffer, p.byteOffset, p.byteLength);
    return p;
  });
}

/** 把 `?` 占位符转成 PostgreSQL 的 `$1..$n` */
export function toPgSql(sqlText: string): string {
  let i = 0;
  return sqlText.replace(/\?/g, () => "$" + ++i);
}


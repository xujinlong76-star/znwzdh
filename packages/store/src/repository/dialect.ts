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

/**
 * Quicklinks 对读取收敛：两列同有非空才成对返回，半对/空串一律双 null。
 * 旧库缺列时 row 上是 undefined，同样收敛双 null，不因缺列打不开列表。
 */
function quicklinkPairFromRow(row: DbRow): { quickPrefix: string | null; templateUrl: string | null } {
  const quickPrefix = strOrNull(row.quick_prefix);
  const templateUrl = strOrNull(row.template_url);
  if (!quickPrefix || !templateUrl) return { quickPrefix: null, templateUrl: null };
  return { quickPrefix, templateUrl };
}

/** 行值 → number|null：NULL 保持 null；PG 的 BIGINT 以字符串返回，Number() 一并归一。 */
function numOrNull(value: unknown): number | null {
  return value == null ? null : Number(value);
}

/** 把站点转成可索引形态：标题+描述+标签一起进语料 */
/**
 * 写入边界的 created_at 归一。
 *
 * 背景（2026-11-08 实测）：`sites.created_at` 声明为 `INTEGER NOT NULL`，
 * 但 SQLite 的动态类型允许把 TEXT 日期串塞进去——批量写入用的是
 * `input.createdAt ?? now`，**调用方给什么存什么**。库里因此出现过 3 行
 * `"2026-11-07 06:47:11"`，进而把 recompute_rank 打挂（NaN → NULL → 撞
 * `sites.weight NOT NULL`，每小时整任务失败）。
 *
 * 归一规则：能当数字用的就用，其次按日期串解析，都不行才回落 fallback。
 * 迁移只修存量，这里负责**不再产生新的脏值**——两道一起才算根治。
 */
export function normalizeCreatedAt(value: unknown, fallback: number): number {
  // 分支一：数值（含"看起来像数字的串"）。
  //
  // 关键点：只要 `Number()` 能给出有限值，就**不再往下走 Date.parse**。
  // 反例：`Date.parse("-1")` 返回 946656000000（被当成 1969 年的某天），
  // 一个明显的无效数字会因此伪装成合理时间戳。数值分支只接受 > 0。
  //
  // 空串/null 要排除：`Number("") === 0`、`Number(null) === 0`，
  // 它们是"没给"，不是"给了 0"。
  const isAbsent = value === null || value === undefined || value === "";
  const asNumber = isAbsent ? Number.NaN : Number(value);
  if (Number.isFinite(asNumber)) {
    return asNumber > 0 ? Math.trunc(asNumber) : fallback;
  }

  // 分支二：日期串。SQLite 的 datetime() 默认格式是 "YYYY-MM-DD HH:mm:ss"，
  // 标准 Date.parse 不认（要 ISO 的 T 分隔），所以先替换分隔符。
  const parsed = Date.parse(String(value).replace(" ", "T"));
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function buildIndexFields(input: { title: string; description?: string | null | undefined; url: string; tags?: string[] | undefined }) {
  const corpus = [input.title, input.description ?? "", ...(input.tags ?? [])].join(" ");
  return {
    ftsTokens: buildFtsTokens([input.title, input.description, input.url, ...(input.tags ?? [])]),
    pinyinFull: pinyinTraits(corpus).full,
    pinyinInitials: pinyinTraits(input.title).initials,
  };
}

/** 把 actions / relations / liveMetrics / workspaces 打包成 metadata JSON 串；四者都缺时返回 null（不写空对象）。 */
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

/**
 * 数据库行转 Site：解析 metadata JSON；标签与分面来自聚合列，actions / relations / liveMetrics 缺失时用增强数据兜底。
 */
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
    popularityScore: Number(row.popularity_score ?? 0),
    popularitySource: strOrNull(row.popularity_source),
    popularityPin: Boolean(row.popularity_pin),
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
// workspaces：metadata 优先，缺失时用 URL 增强数据兜底
    workspaces: (() => {
      const ws = metaParsed.workspaces ?? enhanced.workspaces;
      return Array.isArray(ws) ? (ws as Site["workspaces"]) : enhanced.workspaces;
    })(),
// facets：facet_pairs 聚合串优先，否则读 metadata；scene 分面缺失时由 workspaces 补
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

/**
 * 数据库行转 Category：alt_labels 与 related_categories 解析 JSON 数组，坏值按空数组处理。
 */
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

/** 数据库行转站点关系记录。 */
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

/** 数据库行转收藏记录：tags 为 JSON 数组，坏数据按未打标签处理。 */
export function rowToFavorite(row: DbRow): FavoriteRecord {

  return {
    id: String(row.id),
    userId: String(row.user_id),
    siteId: String(row.site_id),
    folderId: strOrNull(row.folder_id),
    note: strOrNull(row.note),
    // 标签（T22）：JSON 数组；坏数据按「未打标签」处理（不因一行坏 JSON 打不开列表）
    tags: parseFavoriteTags(row.tags),
    // Quicklinks 对：旧库/旧行可能缺列或半对，读取侧收敛为成对形态
    ...quicklinkPairFromRow(row),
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

/** 数据库行转考试关注记录：checked_json 坏值收敛成空数组。 */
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

/** 数据库行转追剧记录：集数取非负整数，节奏 JSON 坏值收敛成 unknown。 */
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

/** 数据库行转热榜条目记录。 */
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

/** 数据库行转热榜源记录：status 非 ok / failed 时收敛成 pending。 */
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

/** 数据库行转日报记录：opening_mode 非 ai 时按 template 处理。 */
export function rowToDailyBrief(row: DbRow): DailyBriefRecord {

  return {
    date: String(row.date),
    generatedAt: Number(row.generated_at ?? 0),
    opening: String(row.opening ?? ""),
    openingMode: row.opening_mode === "ai" ? "ai" : "template",
    payload: String(row.payload ?? "{}"),
  };
}

// 解析收藏标签 JSON 数组；空串 / 坏 JSON / 空数组都返回 null（未打标签）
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

/** 数据库行转收藏夹记录。 */
export function rowToFolder(row: DbRow): FavoriteFolderRecord {

  return {
    id: String(row.id),
    userId: String(row.user_id),
    name: String(row.name),
    sort: Number(row.sort ?? 0),
    createdAt: Number(row.created_at ?? 0),
  };
}

/** 数据库行转用户画像记录：JSON 数组列坏值按空数组处理。 */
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

/** 数据库行转任务记录：payload JSON 解析失败时保留原字符串。 */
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
    dedupeKey: row.dedupe_key === null || row.dedupe_key === undefined ? null : String(row.dedupe_key),
  };
}

/**
 * 数据库行转用户记录：email_verified 兼容 1 与 true 两种写法。
 *
 * 只逐字段映射公开列，password_hash 永不进 UserRecord（类型里也没有
 * 该字段）。调用方查询必须只取公开列（users.ts 的 USER_PUBLIC_COLUMNS），
 * 不得 SELECT * 后整行喂进来——行对象携带哈希会让密码污点扩散到返回值。
 */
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
/** 数据库行转合集记录。 */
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

/** 数据库行转分类治理提案记录：meta JSON 解析失败时按缺失处理。 */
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

/**
 * 把 `?` 占位符转成 PostgreSQL 的 `$1..$n`。
 *
 * 只替换**真正的占位符**：单引号字符串字面量（`''` 为转义的单引号）、
 * 双引号标识符、行注释与块注释里的 `?` 一律不动——
 * 否则字面量里的 `?`（如 `LIKE '%?%'`、PG JSON 运算符 `?`/`?|`/`?&`）
 * 会被错当成占位符，导致后续占位符整体错位一位、参数绑错位置。
 * 值仍走绑定参数，不构成 SQL 注入；这里防的是查错数据 / 500。
 *
 * 注意：美元引用（`$$...$$` / `$tag$...$tag$`）同样按字面量跳过；
 * 本仓 SQL 目前不用美元引用，但状态机里已覆盖，免得将来有人一用就错位。
 */
/** 值位置后必然跟值的关键字：出现在它后面的 `?` 是占位符而非 JSON 运算符 */
const VALUE_KEYWORDS = new Set([
  "select", "values", "set", "and", "or", "not", "in", "like", "ilike",
  "between", "is", "case", "when", "then", "else", "returning", "as",
  "distinct", "exists", "any", "some",
  // PG 的 LIMIT/OFFSET/FETCH 后面也是值位置：漏登记会让尾随占位符被误判成
  // JSON 运算符，PG 收到裸 ? 报 42601（syntax error at end of input）。
  "limit", "offset", "fetch",
]);

/**
 * 判定当前位置的 `?` 是 PG JSON 运算符还是占位符。
 *
 * 规则（按顺序）：
 * 1. 后面紧跟 `|` / `&` → 一定是 `?|` / `?&` 运算符；
 * 2. 前一个单词是值位置关键字（如 `SELECT ?`）→ 占位符；
 * 3. 前一个有效字符能结束一个值（标识符、字面量、`]`、`)`）→ `?` 运算符；
 * 4. 其余（前面是 `=`、`,`、`(` 等）→ 占位符。
 * `out` 是已处理的前缀（字面量/注释已原样保留在里面），从它尾部反推上下文。
 */
function isJsonOperatorQuestionMark(out: string, nextChar: string | undefined): boolean {
  if (nextChar === "|" || nextChar === "&") return true;
  let end = out.length;
  while (end > 0 && /\s/.test(out[end - 1]!)) end--;
  if (end === 0) return false;
  const lastChar = out[end - 1]!;
  let wordStart = end;
  while (wordStart > 0 && /[A-Za-z0-9_]/.test(out[wordStart - 1]!)) wordStart--;
  const lastWord = out.slice(wordStart, end).toLowerCase();
  if (lastWord && VALUE_KEYWORDS.has(lastWord)) return false;
  return /[A-Za-z0-9_\"'\)\]]/.test(lastChar);
}

export function toPgSql(sqlText: string): string {
  let i = 0;
  let out = "";
  let pos = 0;
  const len = sqlText.length;
  while (pos < len) {
    const ch = sqlText[pos]!;
    // 美元引用：$$...$$ 或 $tag$...$tag$，整段按字面量跳过
    if (ch === "$") {
      const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sqlText.slice(pos));
      if (tagMatch) {
        const tag = tagMatch[0];
        const close = sqlText.indexOf(tag, pos + tag.length);
        if (close !== -1) {
          out += sqlText.slice(pos, close + tag.length);
          pos = close + tag.length;
          continue;
        }
      }
    }
    // 单引号字符串字面量：'' 是转义的单引号，不结束字面量
    if (ch === "'") {
      let j = pos + 1;
      while (j < len) {
        if (sqlText[j] === "'") {
          if (sqlText[j + 1] === "'") {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      out += sqlText.slice(pos, Math.min(j + 1, len));
      pos = Math.min(j + 1, len);
      continue;
    }
    // 双引号标识符："?" 不是占位符；"" 是转义的双引号
    if (ch === '"') {
      let j = pos + 1;
      while (j < len) {
        if (sqlText[j] === '"') {
          if (sqlText[j + 1] === '"') {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      out += sqlText.slice(pos, Math.min(j + 1, len));
      pos = Math.min(j + 1, len);
      continue;
    }
    // -- 行注释：到行尾为止
    if (ch === "-" && sqlText[pos + 1] === "-") {
      let j = pos + 2;
      while (j < len && sqlText[j] !== "\n") j++;
      out += sqlText.slice(pos, j);
      pos = j;
      continue;
    }
    // 块注释（含嵌套的 PG 风格不处理——本仓无嵌套注释）
    if (ch === "/" && sqlText[pos + 1] === "*") {
      const end = sqlText.indexOf("*/", pos + 2);
      const j = end === -1 ? len : end + 2;
      out += sqlText.slice(pos, j);
      pos = j;
      continue;
    }
    if (ch === "?") {
      if (isJsonOperatorQuestionMark(out, sqlText[pos + 1])) {
        out += "?";
      } else {
        out += "$" + ++i;
      }
      pos++;
      continue;
    }
    out += ch;
    pos++;
  }
  return out;
}


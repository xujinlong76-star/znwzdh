/**
 * 短剧精选数据（drama-featured.json）的服务端读取。
 *
 * 校验规则与前端 apps/web-overlay/src/lib/drama-featured.ts 保持一致：
 * 坏行跳过并计数、上限 18 部。剧名归一化与 drama_key 必须与前端
 * lib/watchlist.ts 的 dramaKeyFor 完全一致，否则检查器算出的键
 * 对不上用户关注的键——改算法时两边要一起改。
 */
import { existsSync, readFileSync} from "node:fs";
import { dirname, join, resolve} from "node:path";
import { fileURLToPath} from "node:url";

export type DramaCheckKind = "migu-list" | "wikipedia" | "ranking" | "zongyimi-subject" | "soduanju-subject" | "none";

export interface DramaCheck {
 kind: DramaCheckKind;
 url?: string | undefined;
 titleMatch?: string | undefined;
 reason?: string | undefined;
}

export type DramaLinkNote = "剧目页" | "榜单页" | "报道页" | "百科页";

export interface DramaFeatured {
 title: string;
 platformSiteId: string;
 platformTitle: string;
 url: string;
 linkNote: DramaLinkNote;
 episodesKnown: number | null;
 totalEpisodes: number | null;
 /** 题材标签（核实过的才填；详情页首个标签 chip 为主 题材；没核实的留空）。 */
 genres?: string[];
 check: DramaCheck;
}

export const DRAMA_FEATURED_MAX = 18;

/** 与前端 lib/watchlist.ts 的 normalizeDramaTitle 保持一致（不要改算法）。 */
export function normalizeDramaTitle(title: string): string {
 return title.trim().replace(/\s+/g, " ").toLowerCase();
}

/** 与前端 lib/watchlist.ts 的 dramaKeyFor 保持一致。 */
export function dramaKeyFor(platformSiteId: string, title: string): string {
 return `${platformSiteId}::${normalizeDramaTitle(title)}`;
}

/**
 * 预约态键前缀（U-377，与前端 lib/watchlist.ts 同口径）：
 * 开播日历上的剧没有平台信息，键为 `reserved::归一化剧名`，不指向平台入口。
 * 服务端据此前缀判定预约态：不进 due/check 提醒、不进新集检查基线；
 * 开播日提醒（premieringToday）按开播日历快照现算，不依赖条目存开播日。
 */
export const RESERVED_KEY_PREFIX = "reserved::";

/** 是否预约态的键。 */
export function isReservedDramaKey(key: string): boolean {
 return key.startsWith(RESERVED_KEY_PREFIX);
}

/**
 * dr_ 哈希追剧主键的形状（2026-11-30 短剧重构 P1-7，与前端
 * lib/watchlist.ts 的 isDramaIdKey 同口径）：scripts/adaptDramas.ts
 * 的 makeStableId 产出 `dr_` + sha1(canonicalKey) 前 10 位。
 */
export function isDramaIdKey(key: string): boolean {
 return /^dr_[0-9a-f]{10}$/.test(key);
}

/**
 * 是否预约态条目（P1-7）：旧预约键 reserved::，或 dr_ 键 + 无平台
 * （预约键迁到 dr_ 后的形态，平台待确认的语义不变）。与前端
 * lib/watchlist.ts 的 isReservedEntry 同判定。
 */
export function isReservedWatchKey(key: string, platformSiteId: string): boolean {
 return isReservedDramaKey(key) || (isDramaIdKey(key) && platformSiteId === "");
}

const CHECK_KINDS: ReadonlySet<string> = new Set([
 "migu-list",
 "wikipedia",
 "ranking",
 "zongyimi-subject",
 "soduanju-subject",
 "none",
]);
const LINK_NOTES: ReadonlySet<string> = new Set([
 "剧目页",
 "榜单页",
 "报道页",
 "百科页",
]);

// 类型守卫：https:// 开头的字符串
function isHttps(value: unknown): value is string {
 return typeof value === "string" && value.startsWith("https://");
}

// 类型守卫：null 或 0 到 100000 的整数集数
function isEpisodeCount(value: unknown): value is number | null {
 return value === null || (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100000);
}

/**
 * 解析精选剧目配置：逐项校验标题 / 平台 / 链接 / 集数 / 核查类型，不合格的跳过并计数。
 * @param value 未知来源的配置值
 * @returns 合法剧目列表与跳过条数
 */
export function parseDramaFeatured(value: unknown): { dramas: DramaFeatured[]; skipped: number} {
 const list = (value as { dramas?: unknown} | null)?.dramas;
 if (!Array.isArray(list)) return { dramas: [], skipped: 0};
 const dramas: DramaFeatured[] = [];
 let skipped = 0;
 for (const item of list) {
 if (dramas.length >= DRAMA_FEATURED_MAX) break;
 const row = item as Record<string, unknown>;
 const check = row?.check as Record<string, unknown> | undefined;
 const kind = typeof check?.kind === "string"? check.kind: "";
 const valid =
 row!== null && typeof row === "object" &&
 typeof row.title === "string" && row.title.trim().length > 0 && row.title.length <= 80 &&
 typeof row.platformSiteId === "string" && row.platformSiteId.length > 0 &&
 typeof row.platformTitle === "string" && row.platformTitle.length > 0 &&
 isHttps(row.url) &&
 typeof row.linkNote === "string" && LINK_NOTES.has(row.linkNote) &&
 isEpisodeCount(row.episodesKnown) &&
 isEpisodeCount(row.totalEpisodes) &&
 (row.totalEpisodes === null || row.episodesKnown === null || ((row.totalEpisodes as number) >= (row.episodesKnown as number))) &&
 check!== undefined && typeof check === "object" &&
 CHECK_KINDS.has(kind) &&
 (kind === "none"? typeof check.reason === "string" && check.reason.length > 0: isHttps(check.url));
 if (!valid) {
 skipped += 1;
 continue;
}
 dramas.push({
 title: row.title as string,
 platformSiteId: row.platformSiteId as string,
 platformTitle: row.platformTitle as string,
 url: row.url as string,
 linkNote: row.linkNote as DramaLinkNote,
 episodesKnown: row.episodesKnown as number | null,
 totalEpisodes: row.totalEpisodes as number | null,
 // 题材标签：统一快照清洗（raw-inputs）要读它，此前解析时被丢掉，
 // 热门剧在统一快照里恒无题材（M1 守卫实测）。非字符串元素过滤掉。
 genres: Array.isArray(row.genres)
 ? row.genres.filter((g): g is string => typeof g === "string" && g.trim().length > 0)
 : undefined,
 check: {
 kind: kind as DramaCheckKind,
 url: typeof check.url === "string"? check.url: undefined,
 titleMatch: typeof check.titleMatch === "string"? check.titleMatch: undefined,
 reason: typeof check.reason === "string"? check.reason: undefined,
},
});
}
 return { dramas, skipped};
}

const FEATURED_REL_PATH = "apps/web-overlay/src/navsphere/content/drama-featured.json";

/** 按 NAVHUB_REPO_ROOT、工作目录、本模块位置依次找数据文件，不存在返回 null。 */
export function resolveDramaFeaturedPath(): string | null {
 const candidates: string[] = [];
 const envRoot = process.env.NAVHUB_REPO_ROOT;
 if (envRoot) candidates.push(join(envRoot, FEATURED_REL_PATH));
 let dir = resolve(process.cwd());
 for (let i = 0; i < 6; i++) {
 candidates.push(join(dir, FEATURED_REL_PATH));
 const parent = dirname(dir);
 if (parent === dir) break;
 dir = parent;
}
 candidates.push(join(dirname(fileURLToPath(import.meta.url)), "../../../", FEATURED_REL_PATH));
 // Docker 镜像：构建时拷到 apps/api/seed-content/（见 Dockerfile.api）
 candidates.push(join(dirname(fileURLToPath(import.meta.url)), "../../seed-content/drama-featured.json"));
 for (const candidate of candidates) {
 if (existsSync(candidate)) return candidate;
}
 return null;
}

export interface LoadDramaFeaturedOptions {
 readFile?: (path: string) => string;
 featuredPath?: string;
 repoRoot?: string;
}

/** 读数据文件并校验；文件缺失或 JSON 损坏时返回空列表与错误，不抛错。 */
export function loadDramaFeaturedForCheck(options: LoadDramaFeaturedOptions = {}): {
 dramas: DramaFeatured[];
 skipped: number;
 path: string | null;
 error?: string;
} {
 const readFile = options.readFile?? ((path: string) => readFileSync(path, "utf8"));
 const path = options.featuredPath?? (options.repoRoot? join(options.repoRoot, FEATURED_REL_PATH): resolveDramaFeaturedPath());
 if (!path) return { dramas: [], skipped: 0, path: null, error: "找不到 drama-featured.json"};
 let raw: string;
 try {
 raw = readFile(path);
} catch (error) {
 return { dramas: [], skipped: 0, path, error: error instanceof Error? error.message: String(error)};
}
 let parsed: unknown;
 try {
 parsed = JSON.parse(raw);
} catch (error) {
 return { dramas: [], skipped: 0, path, error: error instanceof Error? error.message: String(error)};
}
 const { dramas, skipped} = parseDramaFeatured(parsed);
 return { dramas, skipped, path};
}

/**
 * 存储层门面 —— 保持 NavSphere 原有的两个函数签名，内部改走 StorageAdapter。
 *
 * 为什么用「替换实现」而不是「改调用点」：
 *   NavSphere 全站有 16 个 route 文件、约 69 处调用，都只通过这两个函数读写数据。
 *   保持签名不变，就等于**一行调用点都不用改**，后台（增删改查、拖拽排序、
 *   投稿审核、数据导入导出）整体切换到了真实数据库 —— 这是本次改造能低成本落地的根本原因。
 *
 * 后端由 STORAGE_ADAPTER 选择（默认 http，指向 NavHub 中枢）：
 *   http   -> NavHub 中枢（SQLite / PostgreSQL + AI 检索）
 *   github -> 原版行为（数据存你自己的 GitHub 仓库）
 *   sqlite -> 同进程直连（单机部署，省一次网络往返）
 */
// 注意：不要在这里静态 import @/lib/auth —— 它静态加载 node:crypto，
// 而本模块被根 layout 的 seo/metadata 链引用，任何声明 runtime='edge' 的
// 页面都会把这条链编译进 edge，生产构建因此在收集页面数据阶段失败
// （2026-11-10 实测）。auth 只在下方 getWriteToken 异步回调里用，改动态导入。
// 构建期即内联的基线数据（NavSphere 自带），用作中枢不可用时的兜底。
// 注意：这是「内容兜底」而不是「配置兜底」—— 正常情况下数据来自中枢。
import baselineNavigation from "@/navsphere/content/navigation.json";
import { hubBaseUrl } from '@/lib/hub-base-url'
import baselineSite from "@/navsphere/content/site.json";
import baselineVideos from "@/navsphere/content/videos.json";
// resource-metadata.json 也必须有基线：调用方会执行 `metadata.metadata.unshift(...)`，
// 一旦拿到空对象就会抛 "Cannot read properties of undefined (reading 'unshift')"。
import baselineResourceMetadata from "@/navsphere/content/resource-metadata.json";
import {
  createStorageAdapter,
  resolveAdapterKind,
  StorageError,
  storageTag,
  type StorageAdapter,
  type StorageCooldownState,
} from "@/lib/storage-adapter";
import { HUB_CACHE_TAG } from "@/lib/server/hub-cache";

/** 惰性单例：避免每个请求都重建适配器（会重复读环境变量与构造闭包） */
let cached: StorageAdapter | null = null;

/**
 * 连接冷静期（毫秒）：中枢不可达时，多久内不再向它发起新连接。
 * 默认 5 秒 —— 足够吸收一次 SSR 突发（十几个模块的并发读取），
 * 又能在中枢启动后迅速恢复。显式置 0 表示关闭熔断（每次请求都尝试连接）。
 */
function cooldownFromEnv(env: Record<string, string | undefined>): number {
  const raw = env.NAVHUB_STORAGE_COOLDOWN_MS;
  if (raw === undefined || raw.trim() === "") return 5_000;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 5_000;
  return Math.floor(n);
}

/**
 * 读请求的 Data Cache 有效期（秒）：默认 60。
 *
 * 与 cooldownFromEnv 同一风格（脏环境值一律回退默认，绝不抛错——取数链路
 * 抛错会让首屏 500）。置 0 或 NAVHUB_STORAGE_REVALIDATE_S=0 表示近实时档：
 * 适配器把 0 映射为 1 秒 Data Cache 下限（纯 no-store 在 ISR 路由会触发
 * static-to-dynamic 冻结，见 storage-adapter.ts 的 REALTIME_FLOOR_REVALIDATE_S）。
 * 后台改完至多约 1 秒可见，Web 写侧标签失效仍是立即生效。
 *
 * 默认 60s 的取舍：导航内容是人工策划的，变更频率以天计；后台改完后最多
 * 60s 全站可见，换取 Googlebot 命中缓存、首页 TTFB 从「等一次中枢往返」
 * 降到「本地渲染」。sitemap 用 3600（它更不怕旧），首页更保守。
 */
export function revalidateFromEnv(env: Record<string, string | undefined>): number {
  const raw = env.NAVHUB_STORAGE_REVALIDATE_S;
  if (raw === undefined || raw.trim() === "") return 60;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 60;
  return Math.floor(n);
}

/**
 * 默认档与 fresh 档共用一份连接熔断状态：两档连的是同一个中枢，
 * 熔断按实例隔离会让黑洞场景下分片读三段串行各等满 15s 超时
 * （fresh 跳闸、缓存重试未跳闸再等、整包回落冷静期已过再等），
 * 首页降级基线 45s 才渲染。共用后第一段跳闸、后两段快速失败。
 */
const sharedCooldownState: StorageCooldownState = { unreachableUntil: 0 };

/** http 适配器的配置；revalidateS 抽成参数，供「实时读」第二条链路复用 */
function httpAdapterConfig(revalidateS: number) {
  return {
    kind: "http" as const,
    http: {
      // 服务端渲染走容器内地址；可在部署时用 NAVHUB_STORAGE_BASE_URL 覆盖
      baseUrl:
        hubBaseUrl(),
      token:
        process.env.NAVHUB_STORAGE_TOKEN ||
        process.env.NAVHUB_ADMIN_TOKEN ||
        process.env.NAVHUB_BOOTSTRAP_TOKEN ||
        null,
      cooldownMs: cooldownFromEnv(process.env),
      cooldownState: sharedCooldownState,
      // 读请求进 Next Data Cache（配合路由级 revalidate 变 ISR）；
      // 详见 storage-adapter.ts 里 HttpAdapterOptions.revalidateS 的注释
      revalidateS,
      // 与 /api/hub、lib/server/hub.ts 共用同一个粗粒度标签：任何写成功后
      // revalidateTag 都能把这些缓存读一起失效，保存后刷新即见新值。
      tags: [HUB_CACHE_TAG],
    },
  };
}

/**
 * 取存储适配器（单例）：按环境变量选 http/sqlite/github；sqlite 在 Web 前端直接抛错，github 模式缺 owner/repo 时抛错。
 * @returns 缓存的存储适配器
 */
function getAdapter(): StorageAdapter {
  if (cached) return cached;
  const kind = resolveAdapterKind(process.env);

  if (kind === "http") {
    cached = createStorageAdapter(httpAdapterConfig(revalidateFromEnv(process.env)));
    return cached;
  }

  if (kind === "sqlite") {
    throw new StorageError(
      "STORAGE_ADAPTER=sqlite 不适用于 Web 前端；请使用 http（推荐）或 github。" +
        "storage-adapter.ts 中的 createSqliteAdapter 可满足其他运行环境的直连需求。",
    );
  }

  // github：保留原版能力（数据仍在用户自己的仓库里）
  const owner = process.env.GITHUB_OWNER;
  const repo = process.env.GITHUB_REPO;
  if (!owner || !repo) {
    throw new StorageError(
      "STORAGE_ADAPTER=github 时必须配置 GITHUB_OWNER 与 GITHUB_REPO；" +
        "若想使用58q8中枢，请设置 STORAGE_ADAPTER=http",
    );
  }
  cached = createStorageAdapter({
    kind,
    github: {
      owner,
      repo,
      branch: process.env.GITHUB_BRANCH || "main",
      readToken: process.env.GITHUB_PAT ?? null,
      // 取服务端 GitHub 写 token：优先当前会话用户的服务端 token，取不到回退 GITHUB_PAT
      getWriteToken: async () => {
        // P2 之后 Web 不再持有认证实例（认证宿主在 apps/api）。
        // accessToken 改由 getServerGithubToken 取（该缓存在 P2 后无写入点，
        // 见 lib/auth.ts 文件头说明），实际会回退到 GITHUB_PAT。
        const { getServerGithubToken } = await import("@/lib/auth");
        const { readServerSession } = await import("@/lib/auth-server-session");
        const session = await readServerSession();
        const sub = session?.user?.id;
        return (sub ? getServerGithubToken(sub) : undefined) ?? process.env.GITHUB_PAT ?? null;
      },
    },
  });
  return cached;
}

/**
 * 「绕过一切缓存」的读链路，只给写前的 read-modify-write 用。
 *
 * 为什么默认链路不够：`getFileContent` 有两层缓存（2.5s 进程内 + Next Data Cache
 * 默认 60s）。后台分 tab 保存时，若合并基准取自缓存，第二次保存拿到的是第一次
 * 保存**之前**的现值，整坨覆盖就会把刚写进去的字段抹掉——实测连续保存「分享图 +
 * 页脚备案 + 导航设置」后，中枢里只剩最后一个 tab 的字段。
 * `revalidateS: 0` 显式使用 `cache: 'no-store'`，不依赖路由的默认缓存策略。
 */
let cachedFresh: StorageAdapter | null = null;

export async function readStorageFresh<T = unknown>(path: string): Promise<T | null> {
  if (resolveAdapterKind(process.env) !== "http") {
    // github/sqlite 等其它后端没有 Data Cache 这一层，清掉进程内微缓存即可
    invalidateContentCache(path);
    return (await getAdapter().read(path)) as T | null;
  }
  if (!cachedFresh) cachedFresh = createStorageAdapter(httpAdapterConfig(0));
  return (await cachedFresh.read(path)) as T | null;
}

/** 内容文件的 basename */
function basename(path: string): string {
  return path.split("/").pop() ?? path;
}

/** 判断导航类数据是否"有内容"（空数组等同没有数据） */
function hasNavigation(data: unknown): boolean {
  const items = (data as { navigationItems?: unknown } | null)?.navigationItems;
  return Array.isArray(items) && items.length > 0;
}

/**
 * 导航整包是否真有站点（2026-12-16 AC-3.1b）：分类壳还在、站点全空时
 * hasNavigation 判"有数据"，渲染层却按 countCategorySites>0 把壳全滤掉，
 * 首页静默空白且不挂降级横幅。"空"必须下沉到站点层与渲染口径对齐。
 * videos.json 不走此判（其条目形状不同，保持 hasNavigation 原口径）。
 */
function hasNavSites(data: unknown): boolean {
  const items = (data as { navigationItems?: unknown } | null)?.navigationItems;
  if (!Array.isArray(items)) return false;
  const hasItems = (v: unknown): boolean =>
    Array.isArray((v as { items?: unknown } | null)?.items) &&
    ((v as { items: unknown[] }).items.length > 0);
  return items.some(
    (cat) =>
      hasItems(cat) ||
      (Array.isArray((cat as { subCategories?: unknown })?.subCategories) &&
        ((cat as { subCategories: unknown[] }).subCategories.some(hasItems))),
  );
}

/** 判断是否为"空结构" */
function isEmptyObject(data: unknown): boolean {
  return data === null || data === undefined || typeof data !== "object" || Object.keys(data as object).length === 0;
}

/**
 * resource-metadata.json 的内容判定。
 *
 * 调用方（/api/resource）会执行 `metadata.metadata.unshift(...)`，
 * 因此 metadata 必须是**非空数组**；不能像普通配置那样只判"对象是否为空"，
 * 否则一个合法的空对象会一路传到 unshift 上直接抛错。
 */
function hasMetadataArray(data: unknown): boolean {
  const list = (data as { metadata?: unknown } | null)?.metadata;
  return Array.isArray(list) && list.length > 0;
}

/**
 * 按文件类型取构建期内联的基线。
 */
function baselineFor(name: string): unknown | undefined {
  if (name === "navigation.json" || name === "navigation-default.json") return baselineNavigation;
  if (name === "site.json") return baselineSite;
  if (name === "videos.json") return baselineVideos;
  if (name === "resource-metadata.json") return baselineResourceMetadata;
  return undefined;
}

const contentCache = new Map<string, { data: unknown; expiresAt: number; degraded: boolean }>();
const inflightReads = new Map<string, Promise<{ data: unknown; degraded: boolean }>>();
// 缓存代次（F2-04）：invalidate 时递增，在途旧读完成时发现代次已变
// 就不得回填缓存——此前写后失效被在途旧读覆盖，旧值再活一个 TTL。
const cacheGenerations = new Map<string, number>();
function cacheGeneration(path: string): number {
  return cacheGenerations.get(path) ?? 0;
}
const CACHE_TTL_MS = 2500; // 2.5 秒极速微缓存
const FAILURE_TTL_MS = 1_000;

// 取某路径的内容缓存 TTL：videos.json（12.4MB）缓存 60 秒，其余用默认 TTL
function getCacheTtlForPath(path: string): number {
  // videos.json 达 12.4MB，每次重新网络拉取与 JSON 解析耗费数秒；
  // 写入时 commitFile 会显式 invalidateContentCache，因此缓存 60 秒既安全又极致流畅
  if (path.endsWith("videos.json")) return 60_000;
  return CACHE_TTL_MS;
}

// 失效内容缓存：指定路径只清该路径，不指定则全清（含在途读请求）
export function invalidateContentCache(path?: string) {
  if (path) {
    contentCache.delete(path);
    inflightReads.delete(path);
    cacheGenerations.set(path, cacheGeneration(path) + 1);
  } else {
    contentCache.clear();
    inflightReads.clear();
    for (const key of cacheGenerations.keys()) {
      cacheGenerations.set(key, cacheGeneration(key) + 1);
    }
  }
}

/**
 * 与 getFileContent 同源，只是额外报告「这次是不是降级数据」。
 *
 * 为什么需要这个出口：getFileContent 的兜底是**有意**的（中枢抖动时前台照常渲染），
 * 但对写路径是陷阱——管理员看到的是基线值，保存下去就把中枢里的真实配置覆盖了。
 * 站点设置后台必须先知道降级，再决定让不让保存。
 */
export async function getFileContentWithStatus<T = any>(path: string): Promise<{ data: T; degraded: boolean }> {
  // 单调时钟算 TTL：时长比较与墙钟等价，且 Cache Components 允许
  // performance.now() 出现在预渲染路径（Date.now() 会被判 unstable value）。
  const now = performance.now();
  const cachedItem = contentCache.get(path);
  if (cachedItem && cachedItem.expiresAt > now) {
    return { data: cachedItem.data as T, degraded: cachedItem.degraded };
  }

  // 单飞防击穿：若当前文件已有在途读取请求，后续并发读取合并复用同一 Promise，
  // 杜绝 12MB 的 videos.json 在多路由并发时触发惊群效应与 HTTP 超时。
  const existingInflight = inflightReads.get(path);
  if (existingInflight) {
    return (await existingInflight) as { data: T; degraded: boolean };
  }

  const generationAtStart = cacheGeneration(path);
  const doRead = async (): Promise<{ data: T; degraded: boolean }> => {
    const name = basename(path);
    const baseline = baselineFor(name);
    // 代次未变才允许回填（F2-04 在途旧读覆盖新写）
    const fillCache = (data: unknown, ttlMs: number, degraded: boolean) => {
      if (cacheGeneration(path) === generationAtStart) {
        contentCache.set(path, { data, expiresAt: performance.now() + ttlMs, degraded });
      }
    };

    try {
      const data = await getAdapter().read(path);
      const ttl = getCacheTtlForPath(path);

      if (data === null || data === undefined) {
        const res = (baseline ?? {}) as T;
        // 降级基线只缓存失败 TTL（F2-04）：此前 videos.json 基线
        // 缓存满 60s，中枢恢复后仍长时间读基线。
        fillCache(res, FAILURE_TTL_MS, true);
        return { data: res, degraded: true };
      }

      const looksEmpty =
        name === "navigation.json" || name === "navigation-default.json"
          ? !hasNavSites(data)
          : name === "videos.json"
            ? !hasNavigation(data)
          : name === "resource-metadata.json"
            ? !hasMetadataArray(data)
            : isEmptyObject(data);

      if (baseline !== undefined && looksEmpty) {
        console.warn("[storage] 中枢返回了数据但内容为空，回退到构建期基线:", path);
        fillCache(baseline, FAILURE_TTL_MS, true);
        return { data: baseline as T, degraded: true };
      }
      fillCache(data, ttl, false);
      return { data: data as T, degraded: false };
    } catch (error) {
      const hubUnreachable = error instanceof StorageError && error.unreachable;
      if (!hubUnreachable) {
        console.error("[storage] 读取失败，回退到构建期基线:", path, error);
      }
      const res = (baseline ?? {}) as T;
      fillCache(res, FAILURE_TTL_MS, true);
      return { data: res, degraded: true };
    } finally {
      // 只删自己的在途登记，别删失效后新发起的读
      if (inflightReads.get(path) === inflightPromise) inflightReads.delete(path);
    }
  };

  const inflightPromise: Promise<{ data: T; degraded: boolean }> = doRead();
  inflightReads.set(path, inflightPromise as Promise<{ data: unknown; degraded: boolean }>);
  return await inflightPromise;
}

export async function getFileContent<T = any>(path: string): Promise<T> {
  return (await getFileContentWithStatus<T>(path)).data;
}

/**
 * 「绕过 Data Cache」的读：与 getFileContent 同一基线回落口径，但读请求
 * 走 revalidateS=0 的实时链路（1 秒下限档），不叠加 60 秒 Data Cache 窗口。
 *
 * 给已经自带缓存层的调用方用（首页 loadHomeData 的 'use cache' 60 秒）：
 * 两层 60 秒串联会把中枢直写的最坏收敛拉到 120 秒以上，顶穿 E2E 150 秒
 * 收敛预算（2026-12-09 门槛①复现：还原后 150 秒内首页仍是旧值）。
 * 'use cache' 再生成时读实时值，收敛回到单层 60 秒 + 再生成耗时。
 * 不写进程内 contentCache：实时读的结果不该污染默认链路的缓存口径。
 */
export async function getFileContentFreshWithStatus<T = unknown>(
  path: string,
): Promise<{ data: T; degraded: boolean }> {
  const name = basename(path);
  const baseline = baselineFor(name);
  try {
    const data = await readStorageFresh(path);
    if (data === null || data === undefined) {
      return { data: (baseline ?? {}) as T, degraded: true };
    }
    const looksEmpty =
      name === "navigation.json" || name === "navigation-default.json"
        ? !hasNavSites(data)
        : name === "videos.json"
          ? !hasNavigation(data)
        : name === "resource-metadata.json"
          ? !hasMetadataArray(data)
          : isEmptyObject(data);
    if (baseline !== undefined && looksEmpty) {
      console.warn("[storage] 中枢返回了数据但内容为空，回退到构建期基线:", path);
      return { data: baseline as T, degraded: true };
    }
    return { data: data as T, degraded: false };
  } catch (error) {
    const hubUnreachable = error instanceof StorageError && error.unreachable;
    if (!hubUnreachable) {
      console.error("[storage] 读取失败，回退到构建期基线:", path, error);
    }
    return { data: (baseline ?? {}) as T, degraded: true };
  }
}

export async function getFileContentFresh<T = unknown>(path: string): Promise<T> {
  return (await getFileContentFreshWithStatus<T>(path)).data;
}

/**
 * 读取内容版本号（乐观并发写的前置查询）。
 *
 * 只有 http 适配器有版本列；github / sqlite 后端返回 null，
 * 调用方应据此降级为「不做版本校验」（与历史行为一致）。
 */
export async function getStorageVersion(path: string): Promise<number | null> {
  const adapter = getAdapter();
  if (!adapter.version) return null;
  try {
    return await adapter.version(path);
  } catch {
    return null;
  }
}

/**
 * 严格版版本查询：适配器不支持返回 null（无 CAS 能力，如实降级），
 * 查询失败抛错——不能把瞬时 500 与「不支持」混为一谈静默关掉 CAS。
 */
export async function getStorageVersionStrict(path: string): Promise<number | null> {
  const adapter = getAdapter();
  if (!adapter.version) return null;
  return adapter.version(path);
}

/**
 * 写成功后让该内容路径的 Data Cache 标签失效。
 *
 * 只清进程内 Map（`invalidateContentCache`）不够：`getFileContent` 的读请求进了
 * Next Data Cache（默认 60s），不清标签就会出现「保存成功 → 立刻刷新 → 还是旧值」，
 * 用户再保存一次，用旧值覆盖掉刚写入的新值。
 *
 * 动态 import + try/catch 是必需的：脚本与 vitest 环境没有 `next/cache`，
 * 且 `revalidateTag` 只能在请求上下文里调用。这些情况属于预期，不能影响写入结果。
 */
async function revalidateStorageTag(path: string, content?: string): Promise<void> {
  try {
    const { revalidateTag, revalidatePath } = await import("next/cache");
    revalidateTag(storageTag(path), "max");
    if (path.includes("videos.json")) {
      revalidatePath("/videos");
      revalidatePath("/api/videos");
      // 视频分片（VIDEOS_ISR_PLAN 路线 b）：/videos 等页面改读中枢派生的
      // index/分片/idmap，它们的 Data Cache 条目挂的是各自路径的标签，
      // 只失效 videos.json 本体的话页面会继续吃旧分片——这里一并失效。
      // 分片路径里的分类 id 从本次写入的内容里取（内容不可解析时至少
      // 失效 index 与 idmap，分片靠各自的 revalidate 窗口兜底）。
      const { VIDEOS_INDEX_PATH, VIDEOS_IDMAP_PATH, videoShardPath } = await import(
        "@/lib/video-catalog-paths"
      );
      revalidateTag(storageTag(VIDEOS_INDEX_PATH), "max");
      revalidateTag(storageTag(VIDEOS_IDMAP_PATH), "max");
      if (content) {
        try {
          const parsed = JSON.parse(content) as {
            navigationItems?: Array<{ id?: unknown }>;
          };
          for (const cat of parsed.navigationItems ?? []) {
            if (typeof cat?.id === "string" && cat.id) {
              revalidateTag(storageTag(videoShardPath(cat.id)), "max");
            }
          }
        } catch {
          // 内容不可解析：分片标签靠 revalidate 窗口失效，不影响写入结果
        }
      }
      revalidatePath("/videos/v/[id]", "page");
      revalidatePath("/videos/sitemap.xml");
      revalidatePath("/videos/feed.xml");
    }
    if (path.includes("navigation.json") && !path.includes("navigation-index.json") && !path.includes("navigation-cat-")) {
      // 导航分片（U-36，主方案 A）：首页、考试页改读中枢派生的 index/分类分片，
      // 它们的 Data Cache 条目挂的是各自路径的标签，只失效 navigation.json
      // 本体的话页面会继续吃旧分片——这里一并失效。子片页数不在写入内容里，
      // 按分类 id 逐一失效基础路径与 p1–p4（单分类超 750KB 才切子片，实库最大
      // 分类 340 站、单片约 150–230KB，p4 已是 4 倍余量；超出部分靠各分片的
      // revalidate 窗口兜底，与视频侧同款口径）。
      const { NAVIGATION_INDEX_PATH, navigationShardPath, navigationShardPagePath } = await import(
        "@/lib/navigation-catalog-paths"
      );
      revalidateTag(storageTag(NAVIGATION_INDEX_PATH), "max");
      if (content) {
        try {
          const parsed = JSON.parse(content) as {
            navigationItems?: Array<{ id?: unknown }>;
          };
          for (const cat of parsed.navigationItems ?? []) {
            if (typeof cat?.id === "string" && cat.id) {
              revalidateTag(storageTag(navigationShardPath(cat.id)), "max");
              for (let p = 1; p <= 4; p++) {
                revalidateTag(storageTag(navigationShardPagePath(cat.id, p)), "max");
              }
            }
          }
        } catch {
          // 内容不可解析：分片标签靠 revalidate 窗口失效，不影响写入结果
        }
      }
      revalidatePath("/");
    }
  } catch {
    // 非 Next 运行时 / 非请求上下文：忽略
  }
}

/**
 * 提交文件写入（经存储适配器）：成功后失效缓存并刷新存储标签；409（版本冲突/缩水保护）不重试直接抛，其余失败按 400ms 递增延时重试，默认 3 次。
 * @param path 文件路径
 * @param content 文件内容
 * @param message 提交消息
 * @param retryCount 重试次数，默认 3
 * @param ifVersion 乐观锁版本号
 * @param shrinkConfirm 视频库缩水保护的二阶段确认
 * @returns 写入结果（ok、备注、版本号、尝试次数）
 */
export async function commitFile(
  path: string,
  content: string,
  message: string,
  _token?: string,
  retryCount = 3,
  ifVersion?: number,
  /** 视频库缩水保护的二阶段确认，透传给中枢（见 `StorageWriteOptions`） */
  shrinkConfirm?: { confirmLargeDeletion: boolean; expectedCount: number },
) {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= retryCount; attempt++) {
    try {
      const result = await getAdapter().write(
        path,
        content,
        message,
        ifVersion !== undefined || shrinkConfirm !== undefined
          ? {
              ...(ifVersion !== undefined ? { ifVersion } : {}),
              ...(shrinkConfirm ?? {}),
            }
          : undefined,
      );
      invalidateContentCache(path);
      await revalidateStorageTag(path, content);
      return { ok: true, note: result.note, version: result.version, attempts: attempt };
    } catch (error) {
      lastError = error;
      /**
       * 409 有两种，且都不该在这里重试：
       *   - 版本冲突：重试同一个 `ifVersion` 永远失败，必须由调用方重读后重放；
       *   - 缩水保护：重放同一份内容只会再被拦一次，报错文案得留给上层透传给用户。
       */
      if (error instanceof StorageError && error.status === 409) {
        throw error;
      }
      // 确定性错误不重试（F2-13）：400/401/403/404/422 重放同一
      // 请求结果不变，只会放大中枢压力并拖慢失败反馈。
      if (
        error instanceof StorageError
        && error.status !== undefined
        && [400, 401, 403, 404, 422].includes(error.status)
      ) {
        throw error;
      }
      if (attempt < retryCount) {
        // 指数退避（400ms→800ms→1.6s）：此前线性 400*attempt 短于
        // 中枢熔断冷静期，重试大概率撞同一熔断窗口。
        await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** (attempt - 1)));
        continue;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new StorageError("写入失败: " + path);
}

/**
 * 写入品牌资产文档（R11 正规入口）。
 *
 * http 适配器走中枢 POST /api/site/asset（服务端复验并自算 sha256 拼名，
 * 返回的 name/url 以中枢为准）；github 等无中枢校验层的适配器回退普通
 * commitFile 写内容寻址文档。写入后失效该文档的微缓存，与 commitFile 同口径。
 */
export async function commitSiteAsset(asset: {
  kind: string;
  mime: string;
  ext: string;
  bytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
  data: string;
}): Promise<{ name: string; url: string; sha256: string }> {
  const adapter = getAdapter();
  if (adapter.writeAsset) {
    const written = await adapter.writeAsset({
      kind: asset.kind,
      mime: asset.mime,
      data: asset.data,
      width: asset.width,
      height: asset.height,
    });
    invalidateContentCache("src/navsphere/content/assets/" + written.name + ".json");
    return written;
  }
  const name = asset.kind + "-" + asset.sha256.slice(0, 10) + "." + asset.ext;
  const path = "src/navsphere/content/assets/" + name + ".json";
  await commitFile(
    path,
    JSON.stringify({
      encoding: "base64",
      kind: asset.kind,
      mime: asset.mime,
      bytes: asset.bytes,
      sha256: asset.sha256,
      width: asset.width,
      height: asset.height,
      data: asset.data,
    }),
    "Upload site asset: " + name,
  );
  return { name, url: "/api/site/asset/" + name, sha256: asset.sha256 };
}

/** 供健康检查/调试使用：当前实际生效的适配器类型 */
export function currentAdapterKind(): string {
  return getAdapter().kind;
}
/**
 * 存储适配器 —— 前端与持久化解耦的唯一接缝。
 *
 * 背景（决定了整个改造方案的成本）：
 *   NavSphere 全站的持久化只经过两个函数：
 *       getFileContent(path)             读
 *       commitFile(path, content, ...)   写
 *   共 69 处调用点，读写的都是 3 个 JSON 文件。
 *
 * 所以**不需要碰那 69 处**。只要把这两个函数的实现换成"按 adapter 选择后端"，
 * 整个后台就整体切换了存储层，前端业务代码零改动、也便于跟进上游更新。
 *
 * 三种后端：
 *   github — 原版行为（数据存你自己的 GitHub 仓库，零成本）
 *   http   — 指向 NavHub 中枢（SQLite/Postgres + AI 检索）
 *   sqlite — 服务端直连（Next.js 与数据库同机，无网络开销）
 *
 * 通过 STORAGE_ADAPTER 环境变量选择，默认 http。
 */

export type StorageAdapterKind = "github" | "http" | "sqlite";

export interface StorageWriteOptions {
  /**
   * 乐观并发控制：给出时要求中枢的当前版本与此一致，否则 409。
   *
   * 只有 http 适配器实现（中枢有版本列）；github/sqlite 适配器接受该参数但忽略，
   * 保持行为不变。用途见 `commitFile` 的冲突重试。
   */
  ifVersion?: number;
  /**
   * 视频库缩水保护的二阶段确认（第一段）。
   *
   * 与 `ifVersion` 一样只有 http 适配器透传：github/sqlite 后端没有这道守卫，
   * 参数被忽略不会让写入失败。
   */
  confirmLargeDeletion?: boolean;
  /** 第二段：声明本次真实条数，必须与中枢解析出的条数逐字相等 */
  expectedCount?: number;
}

export interface StorageAdapter {
  readonly kind: StorageAdapterKind;
  read(path: string): Promise<unknown>;
  write(
    path: string,
    content: string,
    message: string,
    opts?: StorageWriteOptions,
  ): Promise<{ ok: true; note?: string; version?: number }>;
  /**
   * 读取当前版本号（乐观并发写的前置查询）。
   * 只有 http 适配器实现；其它后端没有版本列，返回 null 由调用方降级为「不做版本校验」。
   */
  version?(path: string): Promise<number | null>;
  /**
   * 写入品牌资产文档（R11 正规入口）。
   * http 适配器走中枢 POST /api/site/asset（服务端复验 magic bytes 并自算
   * sha256 拼名）；其它后端没有中枢校验层，调用方回退普通 write。
   */
  writeAsset?(asset: {
    kind: string;
    mime: string;
    data: string;
    width?: number | null;
    height?: number | null;
  }): Promise<{ name: string; url: string; sha256: string }>;
}

export class StorageError extends Error {
  /**
   * 显式字段声明 + 赋值，而不是 TS 的构造函数参数属性语法。
   * 原因：Node 的 --experimental-strip-types 只做类型擦除，不支持参数属性这类
   * 会生成运行时代码的语法（报 ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX）。
   */
  readonly status?: number;
  /**
   * true = 连接级故障（中枢不可达 / 超时 / DNS 失败）。
   *
   * 与「中枢可达但返回了错误」（HTTP 4xx/5xx、响应体畸形）严格区分：
   *   - 连接级故障是**预期内的降级路径** —— 回退构建期基线即可，
   *     且熔断器已按冷静期窗口统一告警过，调用方不应再逐请求刷 error 日志；
   *   - 后者是真正值得 error 级告警的异常（中枢活着但出问题）。
   */
  readonly unreachable: boolean;

  // 存储错误的构造：错误名固定为 StorageError，附状态码与是否不可达标记
  constructor(message: string, status?: number, unreachable = false) {
    super(message);
    this.name = "StorageError";
    this.status = status;
    this.unreachable = unreachable;
  }
}

/**
 * 按 STORAGE_ADAPTER 环境变量解析存储后端类型。
 * @param env 环境变量表，默认 process.env
 * @returns github/http/sqlite 三者之一；非法值抛 StorageError
 */
export function resolveAdapterKind(env: Record<string, string | undefined> = process.env): StorageAdapterKind {
  const raw = (env.STORAGE_ADAPTER ?? "http").toLowerCase();
  if (raw === "github" || raw === "http" || raw === "sqlite") return raw;
  throw new StorageError("未知的 STORAGE_ADAPTER: " + raw + "（可选 github | http | sqlite）");
}

/* ------------------------------------------------------------------ *
 * HTTP 适配器：把 path 映射到 NavHub 的 /api/storage
 * ------------------------------------------------------------------ */

/**
 * 连接熔断的共享状态（可选注入）。
 *
 * 同一中枢的多个适配器实例（github.ts 的默认缓存档 + fresh 实时档）
 * 应共用一份：熔断按实例隔离时，中枢黑洞（TCP 连上不回包）下首页
 * 分片读三段串行——fresh 分片等满 15s 超时跳闸、缓存分片重试因另一
 * 实例未跳闸再等 15s、整包回落时冷静期已过再等 15s——降级基线要
 * 45s 才渲染（2026-12-24 线上首页 25s 超时 0B 的代码面成因之一）。
 * 共用后第一段跳闸，后两段在冷静期内快速失败，整页约 15s 内降级。
 * 不注入时每实例独立（测试隔离与历史行为不变）。
 */
export interface StorageCooldownState {
  unreachableUntil: number;
}

export interface HttpAdapterOptions {
  baseUrl: string;
  /** 与同中枢其它实例共用的熔断状态；缺省每实例独立 */
  cooldownState?: StorageCooldownState;
  /** 可选 Bearer token（中枢开启鉴权时需要） */
  token?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /**
   * 连接级故障后的冷静期（毫秒）。期间不再向中枢发起新连接，
   * 读/写直接以连接级错误快速失败。可用 NAVHUB_STORAGE_COOLDOWN_MS 覆盖。
   */
  cooldownMs?: number;
  /**
   * 读请求的 Next Data Cache 有效期（秒）。0 = 近实时档：可缓存读用
   * 1 秒下限（REALTIME_FLOOR_REVALIDATE_S），不再是纯 no-store——
   * 纯 no-store 在静态/ISR 路由会触发 static-to-dynamic 错误把整页
   * 冻结在构建期快照上（2026-12-05 实证，catch 后改缓存重试也救不回，
   * Next 已记录动态 bailout）。1 秒下限让静态路由可正常再生成、
   * 写入后至多约 1 秒可见；豁免大文档与 version 读仍是真 no-store。
   *
   * 解决的问题：没有它时每个 SSR 请求都同步打一次中枢——Googlebot 抓一次
   * 就是一次全量读取，标签云/目录页的爬虫突发还会放大成并发读；带上
   * `next: { revalidate }` 后读请求进 Data Cache，路由配
   * `export const revalidate` 即可 ISR：缓存期内部署秒回，过期后
   * Next 先吐旧内容再后台再生，没有任何请求阻塞在枢纽上。
   * （本机 hub 读延迟实测 5-15ms，此改动省的是「每请求一次的穿透结构与
   * 爬虫突发放大」，不是单次延迟本身。）
   *
   * 两个生效前提（不满足时自动退化为实时读，不会坏）：
   *   1. 路由不是 force-dynamic —— force-dynamic 会让所有 fetch 变 no-store；
   *   2. 请求不带 Authorization —— Next 对带鉴权头的 fetch 默认不缓存
   *      （开了 NAVHUB_STORAGE_TOKEN 的部署保持实时读，属安全降级）。
   *
   * 注意：只给 GET 读加，写（PUT）永远不过缓存；超过 2MB 缓存上限的大文档
   * 连读也不过（见 DATA_CACHE_EXEMPT_FILES）——它们的条目写不进缓存，却会
   * 让上一次写进去的旧快照被无限期当成新数据。
   *
   * revalidateS=0 的例外：静态/ISR 路由的再生成不允许 no-store fetch，
   * Next 会抛 dynamic-usage 错误。此时可缓存的读改用 1 秒 Data Cache
   * （REALTIME_FLOOR_REVALIDATE_S），否则整页冻结在构建期快照上、
   * 且会被误判为中枢不可达。豁免大文档与 version 读仍是真 no-store：
   * 它们出现在静态上下文时按「非连接故障」抛错回退，不跳闸熔断。
   */
  revalidateS?: number;
  /**
   * 读请求的 Data Cache 标签（可选）。可缓存读（revalidateS > 0 与
   * revalidateS=0 的 1 秒近实时档）都会附加：写侧按标签 revalidateTag
   * 才能让「保存后刷新即见新值」与「ISR 页面保持静态」同时成立——
   * 没有标签的条目只能等 revalidate 窗口过期。
   */
  tags?: string[];
}

/**
 * 内容路径 → Data Cache 标签。
 *
 * 读（适配器 `read`）与写（`commitFile` 成功后的 `revalidateTag`）必须用同一个
 * 函数生成标签，否则两边对不上，「保存后刷新还是旧值」的问题依旧存在。
 */
export function storageTag(path: string): string {
  return `storage:${path.replace(/^\/+/, "")}`;
}

/**
 * 永远不进 Data Cache 的内容文件（按文件名匹配读 URL，URL 里的路径是
 * encodeURIComponent 过的，但文件名本身不变）。
 *
 * 为什么必须豁免，而不是「只是缓存不生效」：Next 的 fetch 缓存单条目上限 2MB，
 * 超限的新数据**写不进去**，而旧条目不会因为写不进去被清掉——页面于是一直读
 * 最早那份「还装得下」的快照，且只在日志里留一行 WARN。实测事故：中枢
 * 2026-11-05 22:50 的 navigation.json（1365 条，898KB）落进
 * `apps/web/.next/dev/cache/fetch-cache` 后，数据涨到 4841 条（序列化 3.03MB），
 * 此后每次再生都以 `items over 2MB can not be cached (3029690 bytes)` 失败，
 * 首屏停在两天前的旧目录上——同一屏里旧目录的条目数与中枢实时计数并排显示，
 * 就是「同一个分类两个数字」的来源。
 *
 * 2026-11-11 修正：navigation.json / navigation-default.json **移出**豁免。
 * 当年的 3MB 是自动抓取灌库的数据状态；现在的导航快照是人工策划的
 * （332 站，实测约 0.2MB，离 2MB 上限有 10 倍余量）。而 no-store 的代价在
 * ISR 页面上被证明更致命：首页（revalidate=60）的渲染树里有一次 no-store
 * fetch，运行时再生成必抛 `Page changed from static to dynamic at runtime`，
 * 整页冻结在构建期快照上——导航本身、首页简报条都永远刷不出来，比当年
 * 要防的「旧快照」还彻底。移出后导航读与 site.json 同路：带
 * `storage:<path>` + HUB_CACHE_TAG 双标签进 Data Cache，写侧
 * revalidateTag 保证「保存后刷新即见新值」。防旧陷阱复活靠
 * `warnIfNavigationNearCacheLimit`：体积到 1.5MB 先在日志里报警，
 * 在撞限之前拆快照，而不是撞限之后查事故。
 *
 * videos.json（7MB+，真超限）与 resource-metadata.json 继续豁免实时读：
 * 本机中枢读延迟毫秒级，上面还有 `getFileContent` 的 2.5 秒进程内微缓存与
 * 单飞（`inflightReads`）兜并发惊群。小文件（site.json 等）继续吃缓存——
 * 那才是 ISR 真正在用的那一层，收益与风险都在这里划算。
 *
 * 2026-11-11 补注（/videos ISR 修复，VIDEOS_ISR_PLAN 路线 b）：videos.json
 * 本体**继续豁免**——整包回落读与 BFF 需要它的 no-store 实时性。但 /videos、
 * /videos/v/[id]、sitemap、feed 已改读中枢写后派生的分片文档
 * （videos-index.json / videos-cat-<分类 id>.json / videos-idmap.json，
 * 每片 ≤457KB，读路径在 lib/video-catalog-read.ts）。**分片路径不许加进
 * 本名单**：它们进 Data Cache + storageTag 标签失效正是修复的本体，
 * 加进来等于把 ISR 失效原样搬到分片上。
 */
const DATA_CACHE_EXEMPT_FILES = [
  "videos.json",
  "resource-metadata.json",
];

/** navigation 快照的 Data Cache 体积预警线（字节）：2MB 硬上限的 75% */
const NAVIGATION_CACHE_SIZE_WARN_BYTES = 1_500_000;

/**
 * navigation 移出豁免后的护栏（见 DATA_CACHE_EXEMPT_FILES 注释）：
 * 体积逼近 Data Cache 单条目上限时提前报警。只警告、不改行为——
 * 真到 2MB 该拆快照还是换取数，是届时的人工决策，不是这里的自动降级。
 */
function warnIfNavigationNearCacheLimit(path: string, data: unknown): void {
  if (!path.includes("navigation")) return;
  let size = 0;
  try {
    size = JSON.stringify(data)?.length ?? 0;
  } catch {
    return;
  }
  if (size >= NAVIGATION_CACHE_SIZE_WARN_BYTES) {
    console.warn(
      "[storage] navigation 快照体积已达 " +
        size +
        " 字节，接近 Next Data Cache 单条目 2MB 上限（" +
        path +
        "）。请在撞限前拆分快照或改取数方式，避免重演 2026-11-05 的旧快照冻结事故。",
    );
  }
}

// 判断该 URL 是否豁免 Data Cache（超限大文档须实时读）
function isDataCacheExempt(url: string): boolean {
  return DATA_CACHE_EXEMPT_FILES.some((name) => url.includes(name));
}

/**
 * 静态/ISR 渲染上下文拒绝 no-store fetch 时 Next 抛出的错误（请求根本没
 * 发出去，中枢活不活与它无关）。两种形态：构建/再生成期的
 * `Dynamic server usage: Route ... couldn't be rendered statically ...` 与
 * 运行时的 `Page changed from static to dynamic at runtime ...`。
 *
 * 这类错误绝不能按连接级故障处理：旧实现把「fetch 自身抛出」一律跳闸
 * 熔断，于是 revalidateS=0 的部署（E2E prod 栈）在 ISR 首页的每次再生成
 * 都误报「中枢不可达」、回退构建期基线，播种的分类永远渲染不出来
 * （2026-12-05 first-visit-settings AC-3.2/3.3 空库必败）。
 */
function isDynamicServerUsageError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const digest = (err as Error & { digest?: unknown }).digest;
  if (digest === "DYNAMIC_SERVER_USAGE") return true;
  const message = err.message;
  return (
    message.includes("Dynamic server usage") ||
    message.includes("changed from static to dynamic") ||
    message.includes("couldn't be rendered statically")
  );
}

/**
 * revalidateS=0（「实时读」档）时可缓存读实际使用的 Data Cache 有效期（秒）。
 *
 * 为什么 0 不再等于纯 no-store：静态/ISR 路由的再生成不允许 no-store
 * fetch，Next 会抛 static-to-dynamic 错误把整页冻结在构建期快照上；
 * 而且事后 catch 再改缓存重试也救不回来——Next 已记录这次动态 bailout，
 * 渲染收尾仍会重抛（2026-12-05 prod E2E 实证：播种分类 60 秒内始终
 * 渲染不出来）。所以「实时」在可缓存读上落地为 1 秒缓存：静态路由能
 * 正常再生成，写入后至多约 1 秒可见，且仍带失效标签，Web 写侧
 * revalidateTag 可立即失效。豁免大文档与 version 读不走这条（仍 no-store）。
 */
const REALTIME_FLOOR_REVALIDATE_S = 1;


/**
 * 创建 HTTP 存储适配器：读写走中枢 /api/storage，读请求进 Data Cache，连接级故障触发熔断冷静期。
 * @param opts 适配器选项（中枢地址、fetch 实现、超时、冷静期、缓存秒数与标签）
 * @returns HTTP 存储适配器
 */
export function createHttpAdapter(opts: HttpAdapterOptions): StorageAdapter {
  const base = opts.baseUrl.replace(/\/$/, "");
  const doFetch = opts.fetchImpl ?? fetch;
  const timeout = opts.timeoutMs ?? 15_000;
  const cooldownMs = opts.cooldownMs ?? 5_000;
  const revalidateS = opts.revalidateS ?? 60;
  const tags = opts.tags ?? [];

  /**
   * 连接熔断器（进程内；注入 cooldownState 时同中枢多实例共用，
   * 否则按适配器实例隔离；0 = 未跳闸）。
   *
   * 解决的问题：中枢没启动时，原来的实现对每个请求都老老实实去连一次
   * localhost:8787，再在 getFileContent 的 catch 里刷一条 console.error。
   * 一个 SSR 页面（layout 的 generateMetadata + page + 各数据模块）会打出
   * 十几次连接尝试和十几条同样的错误，把真正的问题淹没在噪声里。
   *
   * 规则：
   *   - 只有**连接级**故障（fetch 自身抛出：ECONNREFUSED / 超时 / DNS）才跳闸；
   *     中枢返回 4xx/5xx 说明它活着，不属于这里。
   *   - 跳闸后进入冷静期：期间读/写直接快速失败，不发连接。
   *   - 任何一次成功响应立即复位（不等冷静期自然结束），并从故障态恢复时
   *     输出一条 info，让「中枢回来了」在日志里可见。
   *   - 跳闸告警按冷静期窗口去重：每个窗口最多一条 warn，不是每个请求一条。
   */
  const cooldownState = opts.cooldownState ?? { unreachableUntil: 0 };

  /** 连接级故障：跳闸并抛出（告警按窗口去重） */
  function tripOnConnectionFailure(reason: string): never {
    // 单调时钟算冷静期（时长比较与墙钟等价；Cache Components 预渲染
    // 路径不允许 Date.now()，performance.now() 可用）。
    const now = performance.now();
    if (now >= cooldownState.unreachableUntil) {
      console.warn(
        cooldownMs > 0
          ? "[storage] 58q8中枢不可达（" +
              base +
              "）：" +
              reason +
              "。已进入 " +
              Math.round(cooldownMs / 1000) +
              " 秒连接冷静期，期间读取回退构建期基线（未启动中枢时此为预期状态，不是故障）。"
          : "[storage] 58q8中枢不可达（" +
              base +
              "）：" +
              reason +
              "。连接熔断已关闭（cooldownMs=0），读取回退构建期基线（未启动中枢时此为预期状态，不是故障）。",
      );
    }
    cooldownState.unreachableUntil = now + cooldownMs;
    throw new StorageError("58q8中枢不可达（" + base + "）：" + reason, undefined, true);
  }

  /** 冷静期内不发新连接，直接以连接级错误快速失败 */
  function throwIfCoolingDown(): void {
    if (performance.now() < cooldownState.unreachableUntil) {
      throw new StorageError(
        "58q8中枢不可达（" + base + "，连接冷静期内，跳过连接尝试）",
        undefined,
        true,
      );
    }
  }

  /** 成功响应：复位熔断器；若此前处于故障态，输出一条恢复日志 */
  function noteSuccess(): void {
    if (cooldownState.unreachableUntil !== 0) {
      cooldownState.unreachableUntil = 0;
      console.info("[storage] 58q8中枢连接已恢复（" + base + "）");
    }
  }

  const headers = (): Record<string, string> => {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (opts.token) h.Authorization = "Bearer " + opts.token;
    return h;
  };

  // HTTP 适配器的核心请求：读进 Data Cache（可按标签失效），连接级故障跳闸熔断，非 2xx 与非法 JSON 抛 StorageError
  async function call(
    url: string,
    init: RequestInit,
    opts: { tags?: string[]; noStore?: boolean } = {},
  ): Promise<unknown> {
    const isBigPayload = url.includes("videos.json") || url.includes("resource-metadata.json");
    const effectiveTimeout = isBigPayload ? Math.max(timeout, 30_000) : timeout;
    // 读请求（GET/无 method）才进 Data Cache；写不过缓存。
    // next 是 Next 对 fetch 的扩展字段，非 Next 环境（脚本/测试的 fetchImpl）忽略。
    const isRead = !init.method || init.method.toUpperCase() === "GET";
    // noStore 用于「必须实时」的读：版本号（乐观并发的判据）绝不能吃 60s 缓存，
    // 否则客户端会拿着过时版本去写，白撞一次 409。
    // 超限大文档（videos 等）同样必须实时读，理由见 DATA_CACHE_EXEMPT_FILES。
    // 其余读一律进 Data Cache：revalidateS=0 的「实时档」用 1 秒下限
    // （REALTIME_FLOOR_REVALIDATE_S），纯 no-store 在静态/ISR 路由会触发
    // static-to-dynamic 冻结，catch 后重试也救不回。
    const useDataCache = isRead && !opts.noStore && !isDataCacheExempt(url);
    const effectiveRevalidateS = revalidateS > 0 ? revalidateS : REALTIME_FLOOR_REVALIDATE_S;
    // 静态标签（构造时给定，用于「整类内容一起失效」）与按路径标签合并去重：
    // 后者是写侧定点失效的抓手，前者保留给需要批量失效的部署。
    const effectiveTags = Array.from(new Set([...tags, ...(opts.tags ?? [])]));

    // 本次尝试的起点（单调时钟）。effectiveTimeout 是「响应头 + 响应体」
    // 的总预算、不是两段各一份：头已耗掉的时间从读体预算里扣，避免
    // 头 15s + 体 15s 叠加成 30s 才降级。dynamic-usage 重试走新的
    // fetchOnce、起点随之重置——那是另一次完整尝试，不与首发叠加。
    let fetchStartedAt = 0;

    async function fetchOnce(cacheRevalidateS: number | null): Promise<Response> {
      fetchStartedAt = performance.now();
      if (cacheRevalidateS === null) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), effectiveTimeout);
        try {
          return await doFetch(url, {
            ...init,
            headers: headers(),
            signal: controller.signal,
            cache: "no-store" as const,
          });
        } finally {
          clearTimeout(timer);
        }
      }
      // Cache Components：带 AbortSignal 的 fetch 在预渲染期被判运行时
      // 数据；走 Data Cache 的读不带信号，只用有界 race 等待并在 finally
      // 清除定时器（防止每次缓存读泄漏一个 15s/30s Timeout 句柄与闭包）。
      const pending = Promise.resolve(
        doFetch(url, {
          ...init,
          headers: headers(),
          next: { revalidate: cacheRevalidateS, ...(effectiveTags.length > 0 ? { tags: effectiveTags } : {}) },
        }),
      );
      // race 先超时时底层 fetch 可能稍后 reject；挂空 catch 防 unhandledRejection
      void pending.catch(() => {});
      let raceTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          pending,
          new Promise<never>((_resolve, reject) => {
            raceTimer = setTimeout(
              () => reject(new Error("中枢缓存读等待超时（" + effectiveTimeout + "ms）")),
              effectiveTimeout,
            );
          }),
        ]);
      } finally {
        if (raceTimer !== undefined) clearTimeout(raceTimer);
      }
    }

    let res: Response;
    try {
      res = await fetchOnce(useDataCache ? effectiveRevalidateS : null);
    } catch (err) {
      if (isDynamicServerUsageError(err)) {
        // Next 在静态/ISR 上下文里拒绝 no-store fetch：请求没有发出去，
        // 这不是连接级故障，绝不跳闸熔断（理由见 isDynamicServerUsageError）。
        const canRetryWithCache =
          isRead && !useDataCache && !opts.noStore && !isDataCacheExempt(url);
        if (!canRetryWithCache) {
          throw new StorageError(
            "静态/ISR 渲染上下文拒绝 no-store 读取（dynamic server usage），未联系中枢：" +
              (err instanceof Error ? err.message : String(err)),
          );
        }
        try {
          res = await fetchOnce(REALTIME_FLOOR_REVALIDATE_S);
        } catch (retryErr) {
          if (isDynamicServerUsageError(retryErr)) {
            throw new StorageError(
              "静态/ISR 渲染上下文拒绝读取（dynamic server usage），未联系中枢：" +
                (retryErr instanceof Error ? retryErr.message : String(retryErr)),
            );
          }
          tripOnConnectionFailure(retryErr instanceof Error ? retryErr.message : String(retryErr));
        }
      } else {
        // 只有 fetch 自身抛出才算连接级故障。必须与下面的「响应处理」分开
        // catch：响应体畸形说明中枢活着，不能跳闸、也不能算 unreachable。
        tripOnConnectionFailure(err instanceof Error ? err.message : String(err));
      }
    }

    // 响应体必须纳入同一总预算：fetchOnce 的超时只界定响应头到达，
    // 头回了、体流停滞时裸 res.text() 会无限挂（2026-12-24 线上首页
    // 多次流出固定 210,608B 后停滞即此形态）。读体超时是停滞、不是
    // 畸形，按连接级故障跳闸；读体抛错（非超时）仍是「中枢活着但
    // 出了问题」，保持不跳闸口径。noteSuccess 因此移到读完体之后：
    // 只回头不回体的中枢不能复位熔断；而完整读完体（含 5xx / 畸形
    // JSON，下方判定）仍证明中枢活着，照旧复位，语义不变。
    let text: string;
    const bodyRemainingMs = effectiveTimeout - (performance.now() - fetchStartedAt);
    if (bodyRemainingMs <= 0) {
      void res.body?.cancel().catch(() => { /* 连接已断开，无需处理 */ });
      tripOnConnectionFailure(
        "中枢响应体读取超时（总预算 " + effectiveTimeout + "ms 已被响应头耗尽）",
      );
    }
    const bodyTimeoutError = new Error("中枢响应体读取超时");
    let bodyTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      text = await Promise.race([
        res.text(),
        new Promise<never>((_resolve, reject) => {
          bodyTimer = setTimeout(() => reject(bodyTimeoutError), bodyRemainingMs);
        }),
      ]);
    } catch (err) {
      if (err === bodyTimeoutError) {
        // 释放停滞的体流占用的连接；取消失败说明连接已断开，可忽略。
        void res.body?.cancel().catch(() => { /* 连接已断开，无需处理 */ });
        tripOnConnectionFailure(
          "中枢响应体读取超时（总预算 " + effectiveTimeout + "ms，响应头已到达但体流停滞）",
        );
      }
      throw new StorageError(
        "读取中枢响应体失败：" + (err instanceof Error ? err.message : String(err)),
      );
    } finally {
      clearTimeout(bodyTimer);
    }

    noteSuccess();

    // ---- 以下均为「中枢可达但出了问题」：不触发熔断 ----
    if (!res.ok) {
      throw new StorageError("中枢返回 " + res.status + "：" + text.slice(0, 300), res.status);
    }
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new StorageError("中枢响应不是合法 JSON：" + text.slice(0, 200));
    }
  }

  return {
    kind: "http",
    // HTTP 适配器读文件：GET 中枢存储接口，按路径打标签供写侧定点失效
    async read(path: string) {
      throwIfCoolingDown();
      // 每个内容路径一个独立标签：写侧按同一标签 revalidateTag，
      // 才能做到「保存后刷新即见新值」而不用把整个 Data Cache 清空。
      const data = await call(
        base + "/api/storage?path=" + encodeURIComponent(path),
        { method: "GET" },
        { tags: [storageTag(path)] },
      );
      warnIfNavigationNearCacheLimit(path, data);
      return data;
    },
    // HTTP 适配器写文件：PUT 中枢存储接口，带提交信息与乐观并发版本号
    async write(path: string, content: string, message: string, writeOpts?: StorageWriteOptions) {
      throwIfCoolingDown();
      const body = JSON.stringify({
        path,
        content,
        message,
        ...(writeOpts?.ifVersion !== undefined ? { ifVersion: writeOpts.ifVersion } : {}),
        // 只在显式给出时入参：省略是中枢「默认拒绝」的判据，传 false 反而像是在试探守卫
        ...(writeOpts?.confirmLargeDeletion !== undefined
          ? { confirmLargeDeletion: writeOpts.confirmLargeDeletion }
          : {}),
        ...(writeOpts?.expectedCount !== undefined ? { expectedCount: writeOpts.expectedCount } : {}),
      });
      const res = (await call(base + "/api/storage", { method: "PUT", body })) as { note?: string; version?: number };
      return { ok: true, note: res?.note, version: res?.version };
    },
    // HTTP 适配器读版本号：必须实时读（noStore），吃缓存会让客户端拿旧版本去写
    async version(path: string) {
      throwIfCoolingDown();
      // 版本号必须实时：它是乐观并发的判据，吃缓存会让客户端拿旧版本去写、白撞 409
      const res = (await call(
        base + "/api/storage/version?path=" + encodeURIComponent(path),
        { method: "GET" },
        { noStore: true },
      )) as { version?: number | null };
      return typeof res?.version === "number" ? res.version : null;
    },
    // HTTP 适配器写品牌资产：走中枢 POST /api/site/asset，通用 PUT 对资产目录恒 403（R11）
    async writeAsset(asset) {
      throwIfCoolingDown();
      const body = JSON.stringify({
        kind: asset.kind,
        mime: asset.mime,
        data: asset.data,
        ...(asset.width !== undefined ? { width: asset.width } : {}),
        ...(asset.height !== undefined ? { height: asset.height } : {}),
      });
      const res = (await call(base + "/api/site/asset", { method: "POST", body })) as {
        name?: string; url?: string; sha256?: string;
      };
      if (!res?.name || !res?.url || !res?.sha256) {
        throw new StorageError("中枢资产上传响应缺少 name/url/sha256");
      }
      return { name: res.name, url: res.url, sha256: res.sha256 };
    },
  };
}

/* ------------------------------------------------------------------ *
 * GitHub 适配器：保留 NavSphere 原版行为
 * ------------------------------------------------------------------ */

export interface GithubAdapterOptions {
  owner: string;
  repo: string;
  branch?: string;
  /** 读用（可以是匿名，公开仓库不需要 token） */
  readToken?: string | null;
  /** 写必须带 token */
  getWriteToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
}

/**
 * 创建 GitHub 存储适配器：读写走 GitHub Contents API，写时带最新 sha，sha 冲突最多重试 3 次。
 * @param opts 适配器选项（仓库 owner/repo、分支、读令牌与写令牌获取器）
 * @returns GitHub 存储适配器
 */
export function createGithubAdapter(opts: GithubAdapterOptions): StorageAdapter {
  const doFetch = opts.fetchImpl ?? fetch;
  const branch = opts.branch ?? "main";

  return {
    kind: "github",
    // GitHub 适配器读文件：Contents API 取原始内容；404 返回空结构而不是抛错
    async read(path: string) {
      const url = "https://api.github.com/repos/" + opts.owner + "/" + opts.repo + "/contents/" + path + "?ref=" + branch;
      const res = await doFetch(url, {
        headers: {
          Accept: "application/vnd.github.v3.raw",
          Authorization: opts.readToken ? "token " + opts.readToken : "",
          "User-Agent": "NavHub",
        },
      });
      // 原版语义：文件不存在时返回空结构而不是抛错，避免首屏 500
      if (res.status === 404) {
        return path.includes("navigation.json") ? { navigationItems: [] } : {};
      }
      if (!res.ok) { /* 响应体无需读取：释放 keep-alive 连接，避免 networkidle 卡死；取消失败说明连接已断开，可忽略 */
          void res.body?.cancel().catch(() => { /* 连接已断开，无需处理 */ }); throw new StorageError("GitHub 读取失败 " + res.status + "：" + path, res.status); }
      return res.json();
    },
    // GitHub 适配器写文件：取最新 sha 后提交 base64 内容，sha 冲突时指数退避重试
    async write(path: string, content: string, message: string) {
      const token = await opts.getWriteToken();
      if (!token) throw new StorageError("未登录，无法写入 GitHub 仓库");

      // 取当前 sha（不存在则新建）
      const metaUrl = "https://api.github.com/repos/" + opts.owner + "/" + opts.repo + "/contents/" + path + "?ref=" + branch;
      let sha: string | undefined;
      const metaInit: RequestInit & { cache?: string } = {
        headers: { Authorization: "token " + token, Accept: "application/vnd.github.v3+json", "User-Agent": "NavHub" },
        // 必须在最新 sha 上提交，否则会 409 冲突
        cache: "no-store",
      };
      const meta = await doFetch(metaUrl, metaInit);
      if (meta.ok) sha = ((await meta.json()) as { sha: string }).sha;

      const base64Content = typeof Buffer !== "undefined"
        ? Buffer.from(content, "utf8").toString("base64")
        : btoa(unescape(encodeURIComponent(content)));

      const body = JSON.stringify({
        message,
        content: base64Content,
        sha,
        branch,
      });

      // GitHub 的 sha 冲突是常态（并发提交），这里做有限次重试
      for (let attempt = 1; attempt <= 3; attempt++) {
        const res = await doFetch("https://api.github.com/repos/" + opts.owner + "/" + opts.repo + "/contents/" + path, {
          method: "PUT",
          headers: { Authorization: "token " + token, Accept: "application/vnd.github.v3+json", "Content-Type": "application/json", "User-Agent": "NavHub" },
          body,
        });
        if (res.ok) return { ok: true, note: "已提交到 GitHub" };
        const err = await res.json().catch(() => ({})) as { message?: string };
        if (attempt < 3 && String(err.message ?? "").toLowerCase().includes("sha")) {
          await new Promise((r) => setTimeout(r, 500 * attempt));
          continue;
        }
        throw new StorageError("GitHub 写入失败：" + (err.message ?? res.status));
      }
      throw new StorageError("GitHub 写入失败：重试次数已用尽");
    },
  };
}

/* ------------------------------------------------------------------ *
 * SQLite 直连适配器：Next.js 与数据库同机时使用
 * ------------------------------------------------------------------ */

/**
 * 直连模式下，前端进程内直接装配 @navhub/api 的上下文。
 * 适合单机部署（省掉一次 HTTP 往返），但要求同一进程能访问数据库文件。
 */
export function createSqliteAdapter(load: () => Promise<{
  readStoragePath: (path: string) => Promise<unknown>;
  writeStoragePath: (path: string, content: string) => Promise<{ ok: true; note: string }>;
}>): StorageAdapter {
  return {
    kind: "sqlite",
    // 懒加载适配器读文件：按需 import 存储模块后转发
    async read(path: string) {
      const mod = await load();
      return mod.readStoragePath(path);
    },
    // 懒加载适配器写文件：按需 import 存储模块后转发
    async write(path: string, content: string) {
      const mod = await load();
      return mod.writeStoragePath(path, content);
    },
  };
}

/* ------------------------------------------------------------------ *
 * 工厂
 * ------------------------------------------------------------------ */

export function createStorageAdapter(config: {
  kind: StorageAdapterKind;
  http?: HttpAdapterOptions;
  github?: GithubAdapterOptions;
  sqlite?: () => Promise<{
    readStoragePath: (path: string) => Promise<unknown>;
    writeStoragePath: (path: string, content: string) => Promise<{ ok: true; note: string }>;
  }>;
}): StorageAdapter {
  switch (config.kind) {
    case "http":
      if (!config.http) throw new StorageError("http 适配器缺少配置");
      return createHttpAdapter(config.http);
    case "github":
      if (!config.github) throw new StorageError("github 适配器缺少配置");
      return createGithubAdapter(config.github);
    case "sqlite":
      if (!config.sqlite) throw new StorageError("sqlite 适配器缺少配置");
      return createSqliteAdapter(config.sqlite);
  }
}

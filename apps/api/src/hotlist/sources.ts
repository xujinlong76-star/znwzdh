/**
 * 全网热榜源注册表 + 逐源解析器。
 *
 * William 拍板口径（2026-11-11）：全量聚合——能聚的平台都聚上；个别明确
 * 禁抓的源用其公开接口或官方榜单页尽量补齐；只存标题 + 链接 + 热度值
 * + 来源侧摘要原文（现阶段仅知乎官方接口返回 Summary），不搬运正文。逐源登记「方式与依据」，拿不到的源如实登记未覆盖及原因，
 * 绝不用造假数据充数。
 *
 * 每个 covered 源的解析器都有真实响应 fixture 守着
 *（apps/api/test/fixtures/hotlist/，2026-11-11 实测录制），源站改版
 * 打破形状时解析器抛错 → 刷新任务把该源标 failed 并保留旧缓存，
 * 不会把坏数据写进榜单。
 */

import { YUYUE_URL } from "../drama/calendar.ts";
import { RANKING_LISTS, RANKINGS_INDEX_URL } from "../drama/ranking-lists.ts";

export interface HotlistItem {
  rank: number;
  title: string;
  url: string;
  hotValue: number | null;
  hotLabel: string | null;
  /**
   * 知乎官方接口返回的配图与摘要：解析器原样返回（与样例逐字核对）；
   * 摘要（summary）入库保存到 hotlist_entries.summary（P0-1 步骤 A），
   * 配图仍丢弃——热榜只存标题 + 链接 + 热度 + 来源侧摘要，不存正文、不存图片
   * （见 packages/store/src/repository/hotlist.ts 头注）。
   */
  thumbnailUrl?: string | null;
  summary?: string | null;
}

/**
 * 热榜源地区登记（199 派单包 C 单，承 139 §3.3 / 36 §2–§4）：
 * scope 口径与 INT-02 SiteScope 对齐——local 单一本地市场 /
 * regional 若干地区 / global 全球 / unknown 无证据。只记录榜单
 * 主要服务市场，不拿公司总部/注册国代替市场；global 不展开全部
 * 国家码（countries 为空），缺证标 unknown、不假填 global。
 * 简报源仅九个、逐源人工登记，basis 写明依据给复核看。
 */
export type HotlistSourceRegionScope = "local" | "regional" | "global" | "unknown";

export interface HotlistSourceRegion {
  scope: HotlistSourceRegionScope;
  /** ISO 3166-1 alpha-2 市场码；global/unknown 必须为空数组 */
  countries: readonly string[];
  /** 登记依据（榜单服务市场证据，不是营销文案） */
  basis: string;
}

export interface HotlistSourceDef {
  id: string;
  name: string;
  /** 平台热榜官方页（前端「去看完整榜单」的落点，也是覆盖依据） */
  homeUrl: string;
  /** 采集方式与依据（登记给运维与复核看，不是营销文案） */
  basis: string;
  /** 地区登记（C 单）：本国优先排序的唯一依据，不用 IP 推断单条内容地区 */
  region: HotlistSourceRegion;
  covered: boolean;
  /** covered=false 时必填：为什么没覆盖（实测结论，不许写「暂无」） */
  uncoveredReason?: string;
  endpoint?: string;
  /** 静态头，或每次请求时现算的头（知乎需要每请求的秒级时间戳 + Bearer 密钥） */
  headers?: Record<string, string> | (() => Record<string, string>);
  parse?: (json: unknown) => HotlistItem[];
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

// 断言响应是 JSON 对象，否则抛错
function asRecord(v: unknown): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("响应不是 JSON 对象");
  return v as Record<string, unknown>;
}

// 断言响应字段是数组，否则抛错
function asArray(v: unknown): unknown[] {
  if (!Array.isArray(v)) throw new Error("响应字段不是数组");
  return v;
}

// 取标题：非字符串返回空串，字符串去首尾空白
function cleanTitle(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/**
 * 单遍解 HTML 实体（HN / Stack Exchange 标题可能带 &quot; &#39; &lt; 等）：
 * 一次正则 + 查表替换，不回扫替换结果，避免链式 replace 的双重解码。
 * 数字实体解析失败原样保留。
 */
const HOT_TITLE_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
};
function decodeHotTitle(s: string): string {
  return s.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, token: string) => {
    if (token[0] === "#") {
      const code = token[1] === "x" || token[1] === "X"
        ? Number.parseInt(token.slice(2), 16)
        : Number.parseInt(token.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return HOT_TITLE_ENTITIES[token.toLowerCase()] ?? match;
  });
}

/** 链接校验：只认 http(s) 绝对 URL，原样保留（HN 的 query 含视频 id 等内容，不可洗）；Ask HN 无 url（null）→ 丢弃 */
function cleanHttpUrl(v: unknown): string {
  const raw = cleanTitle(v);
  if (!raw) return "";
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return raw;
  } catch {
    return "";
  }
}

// 取热度值：字符串转数字，正数取整，否则返回 null
function toHotValue(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

/** 条目收口：标题/链接缺一丢弃，同题去重，rank 按源站顺序重排（1 起） */
function finish(items: Array<Omit<HotlistItem, "rank">>, limit = 50): HotlistItem[] {
  const seen = new Set<string>();
  const out: HotlistItem[] = [];
  for (const item of items) {
    if (!item.title || !item.url || seen.has(item.title)) continue;
    seen.add(item.title);
    out.push({ ...item, rank: out.length + 1 });
    if (out.length >= limit) break;
  }
  if (out.length === 0) throw new Error("解析出 0 条有效条目（源站形状可能已变）");
  return out;
}

/* ------------------------------- 微博热搜 ------------------------------- */

function parseWeibo(json: unknown): HotlistItem[] {
  const data = asRecord(asRecord(json).data);
  const realtime = asArray(data.realtime);
  return finish(
    realtime.map((raw) => {
      const r = asRecord(raw);
      const word = cleanTitle(r.word);
      return {
        title: word,
        url: word ? `https://s.weibo.com/weibo?q=${encodeURIComponent(word)}` : "",
        hotValue: toHotValue(r.num),
        hotLabel: cleanTitle(r.label_name) || null,
      };
    }),
  );
}

/* ------------------------------- 百度热搜 ------------------------------- */

function parseBaidu(json: unknown): HotlistItem[] {
  const data = asRecord(asRecord(json).data);
  const cards = asArray(data.cards);
  const raw: Array<Omit<HotlistItem, "rank">> = [];
  for (const cardRaw of cards) {
    const card = asRecord(cardRaw);
    for (const groupRaw of asArray(card.content)) {
      const group = asRecord(groupRaw);
      if (!Array.isArray(group.content)) continue;
      for (const itemRaw of group.content) {
        const item = asRecord(itemRaw);
        raw.push({
          title: cleanTitle(item.word),
          url: cleanTitle(item.url),
          // wise 接口这一档不给数值热度（只有词与链接），如实留 null，不编造
          hotValue: toHotValue(item.hotScore),
          hotLabel: null,
        });
      }
    }
  }
  return finish(raw);
}

/* ------------------------------- 今日头条 ------------------------------- */

function parseToutiao(json: unknown): HotlistItem[] {
  const data = asArray(asRecord(json).data);
  return finish(
    data.map((raw) => {
      const r = asRecord(raw);
      return {
        title: cleanTitle(r.Title),
        url: cleanTitle(r.Url),
        hotValue: toHotValue(r.HotValue),
        hotLabel: cleanTitle(r.Label) || null,
      };
    }),
  );
}

/* -------------------------------- 抖音 --------------------------------- */

function parseDouyin(json: unknown): HotlistItem[] {
  const data = asRecord(asRecord(json).data);
  const wordList = asArray(data.word_list);
  return finish(
    wordList.map((raw) => {
      const r = asRecord(raw);
      const word = cleanTitle(r.word);
      return {
        title: word,
        url: word ? `https://www.douyin.com/search/${encodeURIComponent(word)}` : "",
        hotValue: toHotValue(r.hot_value),
        hotLabel: null,
      };
    }),
  );
}

/* -------------------------------- B站 ---------------------------------- */

function parseBilibili(json: unknown): HotlistItem[] {
  const root = asRecord(json);
  if (root.code !== 0) throw new Error(`B站接口返回 code=${String(root.code)}`);
  const trending = asRecord(asRecord(root.data).trending);
  const list = asArray(trending.list);
  return finish(
    list.map((raw) => {
      const r = asRecord(raw);
      const keyword = cleanTitle(r.keyword) || cleanTitle(r.show_name);
      return {
        title: keyword,
        url: keyword ? `https://search.bilibili.com/all?keyword=${encodeURIComponent(keyword)}` : "",
        hotValue: toHotValue(r.heat_score),
        hotLabel: null,
      };
    }),
  );
}

/* -------------------------------- 知乎 ---------------------------------
 *
 * 知乎数据开放平台官方 API（developer.zhihu.com/api/v1/content/hot_list，
 * Bearer Access Secret + X-Request-Timestamp 秒级时间戳），2026-11-12
 * 实测 200、30 条；2026-11-15 接线时复测仍为 200、30 条。响应每项只有
 * Title/Url/ThumbnailUrl/Summary 四字段，无数值热度——hotValue 如实留
 * null（与百度 wise 档一致），绝不编造。Url 带
 * utm_medium=openapi_platform&utm_source=<平台分配标识> 追踪参数，
 * 入库前去掉，只留干净问题链接。旧取数口径（移动端 feed 接口
 * api.zhihu.com/topstory/hot-list）已废弃：未走官方开放平台，无密钥、
 * 无额度保障，随时可能被限流，2026-11-15 起不再使用。 */

function parseZhihu(json: unknown): HotlistItem[] {
  const root = asRecord(json);
  if (root.Code !== 0) {
    throw new Error(`知乎接口返回 Code=${String(root.Code)}（${cleanTitle(root.Message)}）`);
  }
  const data = asRecord(root.Data);
  const items = asArray(data.Items);
  return finish(
    items.map((raw) => {
      const r = asRecord(raw);
      return {
        title: cleanTitle(r.Title),
        url: cleanZhihuUrl(r.Url),
        // 官方接口不返回数值热度（2026-11-12 实测：每项只有 Title/Url/ThumbnailUrl/Summary），如实留 null，不编造
        hotValue: null,
        hotLabel: null,
        thumbnailUrl: cleanTitle(r.ThumbnailUrl) || null,
        summary: cleanTitle(r.Summary) || null,
      };
    }),
  );
}

/** 只保留知乎问题页干净链接：去 utm 追踪参数，非法域名/路径直接丢弃该条 */
function cleanZhihuUrl(v: unknown): string {
  const raw = cleanTitle(v);
  if (!raw) return "";
  try {
    const u = new URL(raw);
    if (u.hostname !== "www.zhihu.com" || !u.pathname.startsWith("/question/")) return "";
    u.search = "";
    return u.toString();
  } catch {
    return "";
  }
}

/* -------------------------------- 虎嗅 --------------------------------- */

function parseHuxiu(json: unknown): HotlistItem[] {
  const data = asRecord(asRecord(json).data);
  const datalist = asArray(asRecord(data.moment_list).datalist);
  return finish(
    datalist.map((raw) => {
      const r = asRecord(raw);
      // 动态流条目无独立标题字段，正文 content 以 <br> 分隔，首段即标题
      const content = cleanTitle(r.content);
      const title = content.split("<br>")[0]?.trim() ?? "";
      // object_id 为数字型动态 id，转字符串拼详情页链接
      const objectId =
        typeof r.object_id === "number" ? String(r.object_id) : cleanTitle(r.object_id);
      return {
        title,
        url: objectId ? `https://www.huxiu.com/moment/${objectId}.html` : "",
        // 动态流无数值热度字段，agree_num 为点赞数（多数条目为 0），如实取数不编造
        hotValue: toHotValue(asRecord(r.count_info).agree_num),
        hotLabel: null,
      };
    }),
  );
}

/* ------------------------------ 源注册表 -------------------------------- */

/* ---------------------------- Hacker News ----------------------------
 * HN 官方合作的 Algolia 搜索 API（hn.algolia.com/api/v1/search?tags=front_page）：
 * 匿名无鉴权、单请求、官方公开，2026-12-17 实测 200/30 条（补「0 个英文源」缺口）。
 * 只取 title/url/points 三字段（标题解实体、链接只认 http(s) 绝对 URL、points 作热度），
 * 不产出 summary/thumbnailUrl（落库即 NULL，工单：不存简介配图）。
 * Ask HN 无 url（null）的条目由 finish 丢弃；形状坏抛错，刷新链路标 failed 保留旧榜。 */

function parseHackerNews(json: unknown): HotlistItem[] {
  const hits = asArray(asRecord(json).hits);
  return finish(
    hits.map((raw) => {
      const r = asRecord(raw);
      return {
        title: decodeHotTitle(cleanTitle(r.title)),
        url: cleanHttpUrl(r.url),
        hotValue: toHotValue(r.points),
        hotLabel: null,
      };
    }),
  );
}

export const HOTLIST_SOURCES: readonly HotlistSourceDef[] = [
  {
    id: "weibo",
    name: "微博热搜",
    homeUrl: "https://s.weibo.com/top/summary",
    basis: "微博网页端公开榜单接口 weibo.com/ajax/side/hotSearch（带 Referer），2026-11-11 实测 200、50 条",
    region: { scope: "local", countries: ["CN"], basis: "微博国内站中文热搜榜（s.weibo.com/top/summary），榜单内容与用户面向国内市场，人工登记 local/CN；非以公司注册地定 scope" },
    covered: true,
    endpoint: "https://weibo.com/ajax/side/hotSearch",
    headers: { Referer: "https://weibo.com/", "User-Agent": BROWSER_UA },
    parse: parseWeibo,
  },
  {
    id: "baidu",
    name: "百度热搜",
    homeUrl: "https://top.baidu.com/board?tab=realtime",
    basis: "百度风云榜公开接口 top.baidu.com/api/board，2026-11-11 实测 200",
    region: { scope: "local", countries: ["CN"], basis: "百度风云榜国内站中文热搜（top.baidu.com），榜单面向国内市场，人工登记 local/CN；非以公司注册地定 scope" },
    covered: true,
    endpoint: "https://top.baidu.com/api/board?platform=wise&tab=realtime",
    headers: { "User-Agent": BROWSER_UA },
    parse: parseBaidu,
  },
  {
    id: "toutiao",
    name: "今日头条热榜",
    homeUrl: "https://www.toutiao.com/hot-board/all/",
    basis: "头条网页端公开热榜接口 hot-event/hot-board，2026-11-11 实测 200、50 条",
    region: { scope: "local", countries: ["CN"], basis: "今日头条国内站中文热榜（toutiao.com/hot-board），榜单面向国内市场，人工登记 local/CN；非以公司注册地定 scope" },
    covered: true,
    endpoint: "https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc",
    headers: { "User-Agent": BROWSER_UA },
    parse: parseToutiao,
  },
  {
    id: "douyin",
    name: "抖音热榜",
    homeUrl: "https://www.douyin.com/hot",
    basis: "抖音网页端公开热榜接口 aweme/v1/web/hot/search/list（带 Referer），2026-11-11 实测 200、50 条",
    region: { scope: "local", countries: ["CN"], basis: "抖音国内站中文热榜（douyin.com/hot），与海外 TikTok 分开运营、榜单面向国内市场，人工登记 local/CN" },
    covered: true,
    endpoint: "https://www.douyin.com/aweme/v1/web/hot/search/list/",
    headers: { Referer: "https://www.douyin.com/", "User-Agent": BROWSER_UA },
    parse: parseDouyin,
  },
  {
    id: "bilibili",
    name: "B站热搜",
    homeUrl: "https://www.bilibili.com/v/popular/rank/all",
    basis: "B站官方公开接口 api.bilibili.com/x/web-interface/search/square（热搜词榜），2026-11-11 实测 200；robots 禁抓的是网页，不绕过——只用官方 API",
    region: { scope: "local", countries: ["CN"], basis: "B站国内站中文热搜词榜（bilibili.com/v/popular），榜单面向国内市场，人工登记 local/CN；非以公司注册地定 scope" },
    covered: true,
    endpoint: "https://api.bilibili.com/x/web-interface/search/square?limit=50",
    headers: { "User-Agent": BROWSER_UA },
    parse: parseBilibili,
  },
  {
    id: "zhihu",
    name: "知乎热榜",
    homeUrl: "https://www.zhihu.com/hot",
    basis:
      "知乎数据开放平台官方 API developer.zhihu.com/api/v1/content/hot_list（Bearer Access Secret + X-Request-Timestamp 秒级时间戳），2026-11-12 实测 200、30 条；响应无数值热度，hotValue 留 null（与百度 wise 档一致）；免费额度口径不一（官网 5000/天、第三方 1000/天、开源实测热榜 100/天），按保守 100 次/天估算，每小时 1 次 = 24 次/天；超额后 10 元/千次——熔断，绝不自动转付费",
    region: { scope: "local", countries: ["CN"], basis: "知乎国内站中文热榜（zhihu.com/hot，官方开放平台 hot_list），榜单面向国内市场，人工登记 local/CN" },
    covered: true,
    endpoint: "https://developer.zhihu.com/api/v1/content/hot_list?Limit=30",
    // 知乎请求头：每次现算 Bearer + 秒级时间戳；缺密钥时抛错，不发匿名请求
    headers: () => {
      const secret = (process.env.NAVHUB_ZHIHU_ACCESS_SECRET ?? "").trim();
      if (!secret) {
        throw new Error("知乎热榜未配置 Access Secret（环境变量 NAVHUB_ZHIHU_ACCESS_SECRET 缺失）");
      }
      return {
        Authorization: `Bearer ${secret}`,
        "X-Request-Timestamp": String(Math.floor(Date.now() / 1000)),
        "Content-Type": "application/json",
      };
    },
    parse: parseZhihu,
  },
  {
    id: "hackernews",
    name: "Hacker News",
    homeUrl: "https://news.ycombinator.com/",
    basis:
      "HN 官方合作 Algolia 搜索 API hn.algolia.com/api/v1/search?tags=front_page，匿名无鉴权、单请求、官方公开，2026-12-17 实测 200/30 条；补英文源缺口；无数值热度用 points（可核验）；只取标题+链接+热度，不存简介配图",
    region: { scope: "global", countries: [], basis: "Hacker News 英文全球科技社区 front_page 榜（news.ycombinator.com，仓库 basis 登记为补英文源缺口），无单一国家市场限定，人工登记 global（countries 不展开）；非以运营方所在地定 scope，待官方服务区域证据复核" },
    covered: true,
    endpoint: "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=50",
    headers: { Accept: "application/json" },
    parse: parseHackerNews,
  },
  {
    id: "kuaishou",
    name: "快手热榜",
    homeUrl: "https://www.kuaishou.com/?isHome=1",
    basis: "逐源核查：无公开 JSON 榜单接口（2026-11-12 复核）",
    region: { scope: "local", countries: ["CN"], basis: "快手国内站中文热榜（kuaishou.com），与海外 Kwai 分开运营、榜单面向国内市场，人工登记 local/CN（未覆盖源同样登记，不隐藏）" },
    covered: false,
    uncoveredReason:
      "快手无官方公开热榜接口、无免登录取数路径：官网为前端渲染、GraphQL 需会话凭据，2026-11-11 实测连接失败；2026-11-12 复核仍无官方开放接口，只有付费第三方聚合（SandBase / TikHub / Scavio，按调用约 $0.001–0.002/次、需另购 key），未接入——暂未覆盖，等官方开放接口再补",
  },
  {
    id: "huxiu",
    name: "虎嗅动态",
    homeUrl: "https://www.huxiu.com/moment/",
    basis:
      "虎嗅动态流公开接口 moment-api.huxiu.com/web-v3/moment/feed（动态流即其热榜形态），2026-12-17 实测 200、20 条；动态流无独立标题与数值热度字段，标题取正文 content 首段、url 由 object_id 拼详情页、hotValue 取 count_info.agree_num（点赞数，多数条目为 0，如实留 null 不编造）",
    region: { scope: "local", countries: ["CN"], basis: "虎嗅国内站中文动态流（huxiu.com/moment），内容面向国内市场，人工登记 local/CN；非以公司注册地定 scope" },
    covered: true,
    endpoint: "https://moment-api.huxiu.com/web-v3/moment/feed?platform=www",
    headers: { "User-Agent": BROWSER_UA },
    parse: parseHuxiu,
  },
];

/**
 * 短剧三任务的取数主机（与热榜共用 makeGuardedHotlistFetch 的同一白名单）。
 *
 * 2026-12-10 58q8 巡检裁决纳入：搜短剧主机从代码常量派生
 * （drama/calendar.ts 的 YUYUE_URL、drama/ranking-lists.ts 的
 * RANKING_LISTS / RANKINGS_INDEX_URL，改域名时白名单自动跟随）；
 * 综艺迷主机是 drama-check 的 zongyimi-subject 检查主机，URL 在仓库内
 * drama-featured.json 里逐部登记、主机固定，此处写死精确主机名，
 * 并由 drama-trusted-hosts.test.ts 逐条核对 featured.json 的检查 URL
 * 主机仍与白名单对齐（数据换域名时测试先红）。两主机均为第一方固定
 * 端点、非用户可控 URL；白名单只豁免 198.18/15 段，其余 SSRF 校验
 * （协议/端口/凭证/重定向逐跳/连接 pinning）全部保留（R67）。
 * 修复前两主机不在白名单内，guardedFetch 全拦，三任务快照恒空。
 */
export const DRAMA_TRUSTED_HOSTS: ReadonlySet<string> = new Set([
  new URL(YUYUE_URL).hostname.toLowerCase(),
  new URL(RANKINGS_INDEX_URL).hostname.toLowerCase(),
  ...RANKING_LISTS.map((c) => new URL(c.url).hostname.toLowerCase()),
  "www.zongyimi.com",
]);

/**
 * 热榜采集端点的精确主机名白名单（SSRF 守卫 trustedHosts 的唯一来源）。
 *
 * 为什么需要：本机出口网关用合成地址（198.18.246.x，属 198.18.0.0/15
 * 基准测试段）代理真实出站，六个源域名解析后全落该段，SSRF 守卫的
 * DNS-IP 校验会把它们全拦掉（U-284）。白名单只放行从 covered 源的
 * endpoint 派生的精确主机名；用户提交的 URL 永不走这条路。
 * 从注册表派生而非手写：源增减时白名单自动跟随，不会漂移。
 * 短剧三任务共用同一取数入口，其主机经 DRAMA_TRUSTED_HOSTS 并入
 * （2026-12-10 裁决，见上方注释）；defineTrustedHosts 品牌约束不变，
 * 全仓唯一合法调用方仍是 hotlist/refresh.ts。
 */
export const HOTLIST_TRUSTED_HOSTS: ReadonlySet<string> = new Set([
  ...HOTLIST_SOURCES.flatMap((s) => {
    if (!s.covered || !s.endpoint) return [];
    return [new URL(s.endpoint).hostname.toLowerCase()];
  }),
  ...DRAMA_TRUSTED_HOSTS,
]);

/**
 * 按 id 取热榜源定义；未登记返回 undefined。
 * @param id 热榜源 id
 * @returns 源定义或 undefined
 */
export function hotlistSourceById(id: string): HotlistSourceDef | undefined {
  return HOTLIST_SOURCES.find((s) => s.id === id);
}

/**
 * 本国优先排序（199 C 单，承 139 §3.3 / 36 §3–§4 定版）：
 * 本国源（local/regional 命中用户国家）> 全球源 > unknown
 * （保注册序，不提权不沉底、不假填 global）> 其他地区源；
 * 同档一律保注册序。只排序不隐藏任何源（源集不变，含未覆盖源）。
 *
 * 用户地区为 "GLOBAL"/空/非法码时返回注册原序——公共/SEO 载荷
 * 保 GLOBAL 原序不随地区排序漂移，定位失败不阻断、不弹横幅
 * （36 §3）。地区判定只用源级 region 登记，不用 IP 推断单条
 * 内容地区；用户地区来源（手选>Cookie>IP）由调用方决定，
 * 本函数不读请求、不进公共载荷。
 *
 * @param sources 待排序源（注册序）
 * @param userRegion ISO alpha-2 国家码或 "GLOBAL"
 * @returns 新数组（不改入参），源集与入参一致
 */
export function sortHotlistSourcesByRegion<T extends { region: HotlistSourceRegion }>(
  sources: readonly T[],
  userRegion?: string | null,
): T[] {
  const region = (userRegion ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(region)) return [...sources];
  const tier = (def: T): number => {
    const { scope, countries } = def.region;
    if ((scope === "local" || scope === "regional") && countries.includes(region)) return 0;
    if (scope === "global") return 1;
    if (scope === "unknown") return 2;
    return 3;
  };
  return sources
    .map((def, index) => ({ def, index }))
    .sort((a, b) => tier(a.def) - tier(b.def) || a.index - b.index)
    .map(({ def }) => def);
}

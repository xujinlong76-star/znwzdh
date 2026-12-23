/**
 * 部署后收录验收的纯判定函数（可单测，不做网络请求）。
 *
 * 与 scripts/seo-audit.mjs 的分工：seo-audit 查页面级收录底线
 * （title/description/OG/JSON-LD/内链闭环），本库只查「部署身份与
 * 收录回路」——apex→www 跳转、health build SHA、canonical/og:url
 * 同源、robots 双 sitemap 声明、sitemap 同 host 与规模、/search
 * noindex、站长验证 meta 与 GA 只报有无、IndexNow key 路由只验
 * 格式。验证 meta 的值与 IndexNow key 本身永不进入判定结果，
 * 只输出 present/absent 与长度，避免把配置值写进日志与报告。
 *
 * 分级口径（docs/strategy/seo-postdeploy-check-20261218.md）：
 * - fail：阻断抓取/收录、造成 host 分裂，或与已声明口径矛盾；
 * - warn：不阻断收录，或存在合法替代（如 DNS 验证替代 meta）；
 * - 网络层无法判定由 CLI 以 exit 2 表达，不在本库伪造结论。
 */

/** 站长验证 meta 名单（与 .env.example 的验证 env 一一对应） */
export const VERIFICATION_METAS = [
  "google-site-verification",
  "msvalidate.01",
  "baidu-site-verification",
  "360-site-verification",
  "sogou-site-verification",
];

/** IndexNow key 格式（协议：8–128 位字母/数字/连字符） */
export const INDEXNOW_KEY_PATTERN = /^[A-Za-z0-9-]{8,128}$/;

/** 单个 sitemap 文件的协议上限（Google/Bing 共同口径） */
export const SITEMAP_MAX_URLS = 50_000;
export const SITEMAP_MAX_BYTES = 50 * 1024 * 1024;

/**
 * 归一化 origin：只保留 scheme://host[:port]，非法返回 null。
 * @param value 原始地址
 * @returns 归一化 origin 或 null
 */
export function normalizeOrigin(value) {
  try {
    const url = new URL(String(value ?? "").trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * 判定 apex 跳转：必须是单跳 301/308 到 www origin 且保 path+query。
 * 302 是临时跳转，搜索引擎不把它当永久 canonical 信号，按 fail 计。
 * @param input status 与 Location 头、请求的 path+query、期望 origin
 * @returns { ok, detail }
 */
export function evaluateApexRedirect({ status, location, requestPath = "/", expectedOrigin }) {
  if (status !== 301 && status !== 308) {
    return { ok: false, detail: `apex 返回 ${status}，期望单跳 301/308` };
  }
  let target;
  try {
    target = new URL(location ?? "");
  } catch {
    return { ok: false, detail: "apex 跳转缺少合法 Location" };
  }
  if (target.origin !== expectedOrigin) {
    return { ok: false, detail: `apex 跳到 ${target.origin}，期望 ${expectedOrigin}` };
  }
  const landed = `${target.pathname}${target.search}`;
  if (landed !== requestPath) {
    return { ok: false, detail: `apex 跳转丢路径：请求 ${requestPath} 落到 ${landed}` };
  }
  return { ok: true, detail: `${status} → ${expectedOrigin}${requestPath}` };
}

/** 解码常见 HTML 实体（属性值里 &amp; 最常见）；单遍替换防二次解码（&amp;quot; 只解到 &quot; 字面） */
const ATTR_ENTITIES = { amp: "&", quot: '"', apos: "'", "#39": "'", lt: "<", gt: ">" };
function decodeAttr(value) {
  return String(value ?? "").replace(/&(amp|quot|apos|#39|lt|gt);/gi, (m, name) => ATTR_ENTITIES[name.toLowerCase()] ?? m);
}

/** 从单个标签文本里取属性值（双引号/单引号/无引号都认） */
function attrOf(tag, name) {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  if (!match) return null;
  return decodeAttr(match[1] ?? match[2] ?? match[3] ?? "");
}

/**
 * 从 HTML 提取收录回路相关信号。验证 meta 只报有无，不回传值。
 * @param html 页面 HTML
 * @returns canonical 列表、og:url、robots meta、验证 meta 有无、GA 有无
 */
export function extractHeadSignals(html) {
  const text = String(html ?? "");
  const canonicals = [];
  for (const match of text.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (attrOf(match[0], "rel") ?? "").toLowerCase();
    if (rel.split(/\s+/).includes("canonical")) {
      const href = attrOf(match[0], "href");
      if (href) canonicals.push(href);
    }
  }
  let ogUrl = null;
  let robotsMeta = null;
  const verification = {};
  for (const name of VERIFICATION_METAS) verification[name] = false;
  for (const match of text.matchAll(/<meta\b[^>]*>/gi)) {
    const name = (attrOf(match[0], "name") ?? "").toLowerCase();
    const property = (attrOf(match[0], "property") ?? "").toLowerCase();
    const content = attrOf(match[0], "content");
    if (property === "og:url" && ogUrl === null) ogUrl = content;
    if (name === "robots" && robotsMeta === null) robotsMeta = content;
    if (Object.hasOwn(verification, name) && content) verification[name] = true;
  }
  return {
    canonicals,
    ogUrl,
    robotsMeta,
    verification,
    // 只判有无：gtag 脚本或 GA4 测量 ID 形态出现即视为已配置
    gaPresent: /googletagmanager\.com\/gtag|gtag\(\s*['"]config['"]/.test(text),
  };
}

/**
 * 判定首页 canonical：恰好一条、绝对 URL、与期望 origin 同源。
 * @param canonicals extractHeadSignals 的 canonical 列表
 * @param expectedOrigin 期望 origin
 * @returns { ok, detail }
 */
export function evaluateCanonical(canonicals, expectedOrigin) {
  if (canonicals.length !== 1) {
    return { ok: false, detail: `canonical 有 ${canonicals.length} 条，期望恰好 1 条` };
  }
  let url;
  try {
    url = new URL(canonicals[0]);
  } catch {
    return { ok: false, detail: `canonical 不是绝对 URL：${canonicals[0]}` };
  }
  if (url.origin !== expectedOrigin) {
    return { ok: false, detail: `canonical 指向 ${url.origin}，期望 ${expectedOrigin}（NAVHUB_SITE_URL 口径）` };
  }
  return { ok: true, detail: `canonical ${canonicals[0]}` };
}

/**
 * 判定 og:url 与 canonical 同源。og 不影响收录只影响分享卡，
 * 调用方按 warn 计；但系统性指错 host 说明 SITE_URL 口径错。
 * @param ogUrl og:url 内容（可为 null）
 * @param expectedOrigin 期望 origin
 * @returns { ok, detail }
 */
export function evaluateOgUrl(ogUrl, expectedOrigin) {
  if (!ogUrl) return { ok: false, detail: "缺 og:url" };
  let url;
  try {
    url = new URL(ogUrl);
  } catch {
    return { ok: false, detail: `og:url 不是绝对 URL：${ogUrl}` };
  }
  if (url.origin !== expectedOrigin) {
    return { ok: false, detail: `og:url 指向 ${url.origin}，期望 ${expectedOrigin}` };
  }
  return { ok: true, detail: `og:url ${ogUrl}` };
}

/** robots meta / X-Robots-Tag 是否含 noindex（none 等价于 noindex+nofollow） */
export function hasNoindex(value) {
  return String(value ?? "")
    .toLowerCase()
    .split(/[,\s]+/)
    .some((token) => token === "noindex" || token === "none");
}

/**
 * 解析 robots.txt：Sitemap 声明列表 + `*` 组是否全站 Disallow。
 * 只认 `*` 组的全站封禁；具体 UA 组的 Disallow 不误报到全站。
 * @param text robots.txt 全文
 * @returns { sitemaps, disallowsAll }
 */
export function parseRobots(text) {
  const sitemaps = [];
  let inStarGroup = false;
  let disallowsAll = false;
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const sep = line.indexOf(":");
    if (sep < 0) continue;
    const field = line.slice(0, sep).trim().toLowerCase();
    const value = line.slice(sep + 1).trim();
    if (field === "sitemap") sitemaps.push(value);
    else if (field === "user-agent") inStarGroup = value === "*";
    else if (field === "disallow" && inStarGroup && value === "/") disallowsAll = true;
  }
  return { sitemaps, disallowsAll };
}

/**
 * 分析 sitemap XML：条数、异 host、重复、不可收录路径混入、规模上限。
 * 只看 <loc>；video sitemap 的 thumbnail_loc 等外链不算异 host。
 * @param xml sitemap 全文
 * @param expectedOrigin 期望 origin
 * @returns 统计与问题清单（problems 为硬问题描述）
 */
export function analyzeSitemap(xml, expectedOrigin) {
  const locs = [];
  for (const match of String(xml ?? "").matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)) {
    locs.push(decodeAttr(match[1].trim()));
  }
  const problems = [];
  const seen = new Set();
  let duplicates = 0;
  let foreign = 0;
  let unindexable = 0;
  for (const loc of locs) {
    if (seen.has(loc)) duplicates += 1;
    seen.add(loc);
    let url;
    try {
      url = new URL(loc);
    } catch {
      foreign += 1;
      continue;
    }
    if (url.origin !== expectedOrigin) foreign += 1;
    if (
      url.pathname === "/search" ||
      url.pathname.startsWith("/api/") ||
      url.pathname.startsWith("/admin")
    ) {
      unindexable += 1;
    }
  }
  if (locs.length === 0) problems.push("sitemap 无 <loc> 条目");
  if (locs.length > SITEMAP_MAX_URLS) {
    problems.push(`sitemap ${locs.length} 条超过单文件上限 ${SITEMAP_MAX_URLS}，需分片`);
  }
  if (foreign > 0) problems.push(`sitemap 有 ${foreign} 条异 host/非法 URL`);
  if (duplicates > 0) problems.push(`sitemap 有 ${duplicates} 条重复 URL`);
  if (unindexable > 0) problems.push(`sitemap 混入 ${unindexable} 条不可收录路径（/search、/api/、/admin）`);
  return { count: locs.length, duplicates, foreign, unindexable, problems };
}

/**
 * 解析 sitemap index（分片索引）：识别 index 形态并列出子片 URL。
 * videos sitemap 自分片后是 index，子片 URL 本身不是落地页——只数
 * index 的 <loc> 会把「7 条子片」误当「7 条落地页」恒过下限，子片
 * 404/异 host/空片全漏检（与 IndexNow 推送漏推同根，#1407）。
 * 调用方对 index 必须逐片抓取再用 analyzeSitemap 校验子片内容。
 * @param xml sitemap 全文
 * @param expectedOrigin 期望 origin
 * @returns { isIndex, shards, problems }（problems 为硬问题描述）
 */
export function parseSitemapIndex(xml, expectedOrigin) {
  const text = String(xml ?? "");
  if (!/<sitemapindex[\s>]/i.test(text)) {
    return { isIndex: false, shards: [], problems: [] };
  }
  const shards = [];
  for (const match of text.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)) {
    shards.push(decodeAttr(match[1].trim()));
  }
  const problems = [];
  const seen = new Set();
  let duplicates = 0;
  let foreign = 0;
  for (const shard of shards) {
    if (seen.has(shard)) duplicates += 1;
    seen.add(shard);
    let url;
    try {
      url = new URL(shard);
    } catch {
      foreign += 1;
      continue;
    }
    if (url.origin !== expectedOrigin) foreign += 1;
  }
  if (shards.length === 0) problems.push("sitemap index 无子片条目");
  if (foreign > 0) problems.push(`sitemap index 有 ${foreign} 条异 host/非法子片 URL`);
  if (duplicates > 0) problems.push(`sitemap index 有 ${duplicates} 条重复子片 URL`);
  return { isIndex: true, shards, problems };
}

/**
 * 判定 IndexNow key 路由响应。只报状态与长度，永不回传 key 值。
 * 404 = 未配置（调用方按 warn/跳过计）；200 但格式非法 = 已配置却坏，按 fail。
 * @param status HTTP 状态码
 * @param body 响应体
 * @returns { state: 'ok'|'unconfigured'|'broken', detail }
 */
export function evaluateIndexNowKeyRoute(status, body) {
  if (status === 404) return { state: "unconfigured", detail: "key 路由 404（未配置 NAVHUB_INDEXNOW_KEY）" };
  if (status !== 200) return { state: "broken", detail: `key 路由返回 ${status}` };
  const key = String(body ?? "").trim();
  if (!INDEXNOW_KEY_PATTERN.test(key)) {
    return { state: "broken", detail: `key 路由 200 但内容不是合法 key（长度 ${key.length}，疑似 HTML fallback）` };
  }
  return { state: "ok", detail: `key 路由 200，key 格式合法（长度 ${key.length}，值不回显）` };
}

/**
 * 判定 health 响应与期望 build SHA。未给期望时只报告实际 SHA，
 * 由调用方按 warn 提示「未核对部署版本」。
 * @param body health JSON（可为 null）
 * @param expectedSha 期望 SHA 前缀（可为 null）
 * @returns { ok, detail, actualSha }
 */
export function evaluateHealth(body, expectedSha) {
  const actualSha = typeof body?.build?.sha === "string" ? body.build.sha.trim().toLowerCase() : null;
  if (!body || body.ok !== true) {
    return { ok: false, detail: "health ok!=true", actualSha };
  }
  if (expectedSha) {
    const expected = String(expectedSha).trim().toLowerCase();
    if (!actualSha) return { ok: false, detail: "health 缺 build.sha，无法核对部署版本", actualSha };
    if (!actualSha.startsWith(expected)) {
      return { ok: false, detail: `线上 build ${actualSha.slice(0, 12)} 与期望 ${expected.slice(0, 12)} 不符（还没部署到目标版本）`, actualSha };
    }
    return { ok: true, detail: `health ok，build ${actualSha.slice(0, 12)} 与期望一致`, actualSha };
  }
  return { ok: true, detail: `health ok，build ${actualSha ? actualSha.slice(0, 12) : "未知"}（未给 --expect-build-sha，未核对）`, actualSha };
}

/**
 * 汇总检查结果为退出码：有 fail → 1；只有 warn/pass → 0。
 * 网络层无法判定（exit 2）由 CLI 在抓取失败时直接表达。
 * @param checks [{ name, level: 'pass'|'warn'|'fail', detail }]
 * @returns { exitCode, pass, warn, fail }
 */
export function summarize(checks) {
  const pass = checks.filter((c) => c.level === "pass").length;
  const warn = checks.filter((c) => c.level === "warn").length;
  const fail = checks.filter((c) => c.level === "fail").length;
  return { exitCode: fail > 0 ? 1 : 0, pass, warn, fail };
}

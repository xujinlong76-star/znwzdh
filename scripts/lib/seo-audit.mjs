/**
 * SEO 运行时审计的纯函数部分（可单测，不做网络请求）。
 *
 * 只做「抓回来的 HTML 是否满足收录底线」这件事：title / description /
 * canonical / robots / h1 / lang / OG / JSON-LD / 站内链接闭环。业务正确性
 * 归各页面的结构测试，这里回答的是部署后真实响应里的表现。
 *
 * `auditPageDetailed` 返回带 kind 的明细（meta / canonical / robots / og /
 * jsonld / links），CLI 用它统计 `ogMissing` 等汇总字段；`auditPage` 保留
 * 纯字符串返回值，给旧调用方和单测用。
 */

import { isAllowedHost } from "./url-host.mjs";

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

// 安全地把码点转字符：非法码点返回空串
function fromCodePointSafe(value) {
  const code = Number(value);
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return "";
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

/**
 * 解码 HTML 实体：数字实体（十进制/十六进制）与命名实体。
 * @param value 原始文本
 * @returns 解码后的文本
 */
export function decodeHtmlEntities(value) {
  return String(value ?? "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => fromCodePointSafe(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => fromCodePointSafe(parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? m);
}

/** 从 sitemap XML 里取出 URL 列表；只保留 http/https */
export function parseSitemapLocs(xml) {
  const out = [];
  for (const match of String(xml ?? "").matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)) {
    const raw = decodeHtmlEntities(match[1]).trim();
    if (!/^https?:\/\//i.test(raw)) continue;
    out.push(raw);
  }
  return [...new Set(out)];
}

/** 按属性名取 `<meta>` 的 content（name= 与 content= 顺序任意） */
export function metaContent(html, name) {
  const wanted = String(name).toLowerCase();
  for (const tag of String(html ?? "").match(/<meta\b[^>]*>/gi) ?? []) {
    const nameMatch = /\bname\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag);
    if (!nameMatch || nameMatch[2].trim().toLowerCase() !== wanted) continue;
    const content = /\bcontent\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag);
    return content ? decodeHtmlEntities(content[2]) : "";
  }
  return null;
}

/** 按 property 取 `<meta>` 的 content（og:url 等） */
export function metaPropertyContent(html, property) {
  const wanted = String(property).toLowerCase();
  for (const tag of String(html ?? "").match(/<meta\b[^>]*>/gi) ?? []) {
    const propMatch = /\bproperty\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag);
    if (!propMatch || propMatch[2].trim().toLowerCase() !== wanted) continue;
    const content = /\bcontent\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag);
    return content ? decodeHtmlEntities(content[2]) : "";
  }
  return null;
}

/** `<link rel="...">` 的 href（rel 支持空格分隔的多值） */
export function linkHref(html, relValue) {
  const wanted = String(relValue).toLowerCase();
  for (const tag of String(html ?? "").match(/<link\b[^>]*>/gi) ?? []) {
    const rel = /\brel\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag);
    if (!rel || !rel[2].toLowerCase().split(/\s+/).includes(wanted)) continue;
    const href = /\bhref\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag);
    return href ? decodeHtmlEntities(href[2]) : "";
  }
  return null;
}

/**
 * 取所有 `<script type="application/ld+json">` 的原文。
 * 不做实体解码：script 是 raw text，内容里的 `&amp;` 不是 HTML 实体。
 */
export function extractJsonLd(html) {
  const blocks = [];
  const pattern = /<script\b[^>]*\btype\s*=\s*(?:(["'])application\/ld\+json\1|application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of String(html ?? "").matchAll(pattern)) {
    blocks.push(match[2].trim());
  }
  return blocks;
}

/** 取所有 `<a href>` 的目标；只解析已带引号的写法（Next 输出如此） */
export function extractAnchors(html) {
  const hrefs = [];
  for (const tag of String(html ?? "").match(/<a\b[^>]*>/gi) ?? []) {
    const href = /\bhref\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag);
    if (href) hrefs.push(decodeHtmlEntities(href[2]));
  }
  return hrefs;
}


/**
 * 解析一页 HTML 的 SEO 要素：标题、描述、canonical、robots、OG 标签、JSON-LD、锚点、h1 数与语言。
 * @param html 页面 HTML
 * @param url 页面 URL
 * @returns 解析结果
 */
export function analyzeHtml(html, url) {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(String(html ?? ""));
  const langMatch = /<html\b[^>]*\blang\s*=\s*(["'])([\s\S]*?)\1/i.exec(String(html ?? ""));
  return {
    url,
    title: titleMatch ? decodeHtmlEntities(titleMatch[1]).trim() : null,
    description: metaContent(html, "description"),
    canonical: linkHref(html, "canonical"),
    robots: metaContent(html, "robots"),
    ogUrl: metaPropertyContent(html, "og:url"),
    ogImage: metaPropertyContent(html, "og:image"),
    ogType: metaPropertyContent(html, "og:type"),
    ogSiteName: metaPropertyContent(html, "og:site_name"),
    ogLocale: metaPropertyContent(html, "og:locale"),
    jsonLd: extractJsonLd(html),
    anchors: extractAnchors(html),
    h1Count: (String(html ?? "").match(/<h1\b[^>]*>/gi) ?? []).length,
    lang: langMatch ? langMatch[2].trim() : null,
  };
}

/** 统一尾斜杠与百分号编码差异，避免把「同一地址的两种写法」误报成 canonical 错 */
export function normalizeUrl(value, base) {
  try {
    const url = new URL(value, base);
    url.hash = "";
    const path = url.pathname.replace(/\/+$/, "") || "/";
    return `${url.protocol}//${url.host}${path}${url.search}`;
  } catch {
    return null;
  }
}

/**
 * 校验 JSON-LD：必须是合法 JSON、声明 schema.org 上下文、节点带 @type；
 * BreadcrumbList / ItemList 的 position 从 1 连续；任何位置禁止 aggregateRating。
 * 返回问题列表。
 */
function auditJsonLdNode(node, add) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return;
  const hasGraph = Array.isArray(node["@graph"]);
  const type = node["@type"];
  // @graph 容器可以不带 @type，但子节点必须是可识别的 schema 节点
  if (!hasGraph && (!type || (Array.isArray(type) && type.length === 0))) {
    add("JSON-LD 缺少 @type");
  }
  const types = Array.isArray(type) ? type : type ? [type] : [];
  for (const name of types) {
    if (name !== "BreadcrumbList" && name !== "ItemList") continue;
    const items = Array.isArray(node.itemListElement) ? node.itemListElement : [];
    items.forEach((item, index) => {
      const position = Number(item?.position);
      if (position !== index + 1) {
        add(`JSON-LD ${name} 的 position 应从 1 连续（第 ${index + 1} 项为 ${item?.position ?? "空"}）`);
      }
    });
  }
  if (hasGraph) {
    for (const child of node["@graph"]) auditJsonLdNode(child, add);
  }
}

// 递归找 JSON-LD 里的 aggregateRating（禁止编造评分），找到记一条 issue
function findAggregateRating(value, add) {
  if (!value || typeof value !== "object") return;
  if (!Array.isArray(value) && Object.prototype.hasOwnProperty.call(value, "aggregateRating")) {
    add("JSON-LD 出现 aggregateRating（禁止编造评分）");
  }
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    findAggregateRating(child, add);
  }
}

/**
 * JSON-LD 的 `@context` 是否声明了 schema.org。
 *
 * CodeQL #130：`JSON.stringify(context).includes("schema.org")` 是子串匹配，
 * `"https://evil.com/?schema.org"` / `"https://schema.org.evil.com/"` 都会
 * 通过检查。改为递归收集 @context 里的全部字符串值（字符串 / 数组 /
 * 对象 `@vocab` 等），逐个用 isAllowedHost（new URL + 协议校验 + 主机名
 * 严格比对）校验；任一通过即视为声明。`http://schema.org` 与
 * `https://schema.org` 均合法；协议相对（`//schema.org`）与相对路径
 * （`/schema.org`）`new URL` 抛错，视为未声明。
 */
export function declaresSchemaOrg(context) {
  const stack = [context];
  const seen = new Set();
  while (stack.length > 0) {
    const value = stack.pop();
    if (typeof value === "string") {
      if (isAllowedHost(value, ["schema.org"])) return true;
    } else if (Array.isArray(value)) {
      for (const item of value) stack.push(item);
    } else if (value && typeof value === "object") {
      if (seen.has(value)) continue;
      seen.add(value);
      for (const item of Object.values(value)) stack.push(item);
    }
  }
  return false;
}

/**
 * 审计 JSON-LD 区块：合法 JSON、schema.org 声明、节点规则与禁编造评分。
 * @param blocks JSON-LD 文本块
 * @returns 去重后的 issue 列表
 */
export function auditJsonLd(blocks) {
  const issues = [];
  const seen = new Set();
  // 记一条 JSON-LD issue（去重）
  const add = (message) => {
    if (seen.has(message)) return;
    seen.add(message);
    issues.push(message);
  };

  for (const [index, block] of [...(blocks ?? [])].entries()) {
    let data;
    try {
      data = JSON.parse(block);
    } catch {
      add(`JSON-LD #${index + 1} 不是合法 JSON`);
      continue;
    }
    const roots = Array.isArray(data) ? data : [data];
    if (roots.length === 0) add(`JSON-LD #${index + 1} 为空`);
    for (const root of roots) {
      if (!root || typeof root !== "object" || Array.isArray(root)) {
        add(`JSON-LD #${index + 1} 顶层不是对象`);
        continue;
      }
      const context = root["@context"];
      if (!context || !declaresSchemaOrg(context)) {
        add("JSON-LD 缺少 @context 或未声明 schema.org");
      }
      auditJsonLdNode(root, add);
      findAggregateRating(root, add);
    }
  }

  return issues;
}

/**
 * 站内链接闭环：爬虫首轮就要能从 SSR HTML 走到下一层。
 *   /                 → 至少 1 条 `/category/` 链接
 *   /site/*           → 至少 1 条指向其他站点的 `/site/` 链接
 *   /category/<id>    → 至少 1 条 `/site/` 链接
 * 外链、自链、锚点不计入。
 */
export function auditInternalLinks(url, anchors) {
  let page;
  try {
    page = new URL(url);
  } catch {
    return [];
  }
  const path = page.pathname.replace(/\/+$/, "") || "/";
  let match = null;
  let message = null;
  if (path === "/") {
    /**
     * 首页必须有分类入口。
     *
     * 接受 `/category`（总览 hub）与 `/category/{slug}`（达标分类）两种形态：
     * 达标分类不足门槛时，首页目录带会整体隐藏（链到未达标分类就是链到 404），
     * 此时 `/category` 总览是**唯一合法的分类入口**。只认子路径会把
     * 「数据薄但结构正确」的首页误判成内链缺失。
     * 子分类链接是否真的渲染，由 test/home-directory.test.ts 的源码守卫负责。
     */
    match = (hrefPath) => hrefPath === "/category" || hrefPath.startsWith("/category/");
    message = "首页缺少 /category 站内链接";
  } else if (path.startsWith("/site/")) {
    // 判断某站内链接是否为指向其他站点详情页的链接
    match = (hrefPath) => hrefPath.startsWith("/site/") && (hrefPath.replace(/\/+$/, "") || "/") !== path;
    message = "站点详情缺少相关 /site/ 站内链接";
  } else if (/^\/category\/[^/]+$/.test(path)) {
    // 判断某站内链接是否为分类页的 /site/ 链接
    match = (hrefPath) => hrefPath.startsWith("/site/");
    message = "分类页缺少 /site/ 站内链接";
  }
  if (!match) return [];

  const found = (anchors ?? []).some((href) => {
    try {
      const target = new URL(href, page);
      if (target.origin !== page.origin) return false;
      return match(target.pathname);
    } catch {
      return false;
    }
  });
  return found ? [] : [message];
}

/**
 * 「图片指向本机、页面不指向本机」= Next 在 metadataBase 缺席时用
 * `http://localhost:3000` 兜底解析出来的地址。审计的 base 本身就是 localhost 时
 * 光看 host 不够（本地/dev 也是 localhost），所以要连端口一起比。
 */
export function isBogusLocalOriginAsset(assetUrl, pageUrl) {
  const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i;
  try {
    const asset = new URL(assetUrl, pageUrl);
    const page = new URL(pageUrl);
    if (!LOCAL_HOST_RE.test(asset.hostname)) return false;
    // 真域名页面 + 本机图片：分享图必然打不开，是配置缺失。
    if (!LOCAL_HOST_RE.test(page.hostname)) return true;
    // 两边都是本机但端口不同（页面 :3078、图片 :3000）说明这个地址不是当前服务
    // 解析出来的，而是构建期 metadataBase 兜底值被烤进产物的残留 —— 实测
    // `/algorithms`（当时无 revalidate）三连 HIT 一直是 http://localhost:3000。
    // 端口相同则不报：那是本地/dev 的正常形态，报了就是常年红在无关处。
    return asset.port !== page.port;
  } catch {
    return false;
  }
}

/**
 * 单页收录底线检查的明细版。`kind` 用于 CLI 汇总：
 * meta / canonical / robots / og / jsonld / links。
 */
export function auditPageDetailed(page, { expectIndexable = true } = {}) {
  const issues = [];
  // 记一条 SEO issue（种类 + 消息）
  const push = (kind, message) => issues.push({ kind, message });

  if (!page.title) push("meta", "缺少 <title>");
  else if (page.title.length < 4) push("meta", `<title> 过短（${page.title.length} 字符）`);

  if (typeof page.description !== "string" || !page.description.trim()) {
    push("meta", "缺少 meta description");
  }
  if (!page.lang) push("meta", "<html> 缺少 lang");
  if (page.h1Count !== 1) push("meta", `<h1> 数量为 ${page.h1Count}（应为 1）`);

  if (!page.canonical) {
    push("canonical", "缺少 canonical");
  } else {
    const got = normalizeUrl(page.canonical, page.url);
    const want = normalizeUrl(page.url, page.url);
    if (!got || got !== want) push("canonical", `canonical 指向 ${page.canonical}（期望 ${page.url}）`);
  }

  if (expectIndexable && /noindex/i.test(page.robots ?? "")) {
    push("robots", `出现在 sitemap 却声明 noindex（${page.robots}）`);
  }

  if (expectIndexable) {
    if (!page.ogImage) push("og", "缺少 og:image");
    else if (isBogusLocalOriginAsset(page.ogImage, page.url)) {
      // 专防 metadataBase 缺席的那一类静默错误：Next 在没有 metadataBase 时
      // 用 `http://localhost:3000` 兜底解析相对图片地址，于是分享卡的图片指向
      // 一个绝不存在的外域地址。canonical / og:url 不会被兜底（保持相对，
      // 且相对地址已由上面两条比对覆盖），只有 images 会中招。
      // 根因是部署侧没注入 NAVHUB_SITE_URL；构建期首份 ISR 快照也可能暂时如此，
      // 一个 revalidate 周期后自愈，所以这条报「配置/快照」而不是「页面坏了」。
      push(
        "og",
        `og:image 指向本机地址（${page.ogImage}）：NAVHUB_SITE_URL 未注入时 Next 用 http://localhost:3000 兜底 metadataBase；若线上确实配了，说明抓到的是构建期首份快照，等一个 revalidate 周期复查`,
      );
    }
    if (!page.ogType) push("og", "缺少 og:type");
    if (!page.ogSiteName) push("og", "缺少 og:site_name");
    if (!page.ogLocale) push("og", "缺少 og:locale");
  }
  if (page.ogUrl) {
    const og = normalizeUrl(page.ogUrl, page.url);
    const canonical = page.canonical ? normalizeUrl(page.canonical, page.url) : null;
    if (canonical && og !== canonical) push("og", `og:url（${page.ogUrl}）与 canonical 不一致`);
  } else if (expectIndexable) {
    push("og", "缺少 og:url");
  }

  for (const message of auditJsonLd(page.jsonLd ?? [])) push("jsonld", message);

  if (expectIndexable) {
    for (const message of auditInternalLinks(page.url, page.anchors ?? [])) push("links", message);
  }

  return issues;
}

/**
 * 单页收录底线检查。返回问题字符串（空数组 = 通过）。
 * `expectIndexable=false` 用于明确的 noindex 页面（本脚本默认只查 sitemap，
 * 因此 sitemap 里的页面一律期望可索引）。
 */
export function auditPage(page, options) {
  return auditPageDetailed(page, options).map((item) => item.message);
}

/** 从 sitemap 里等距抽样：始终包含首尾，避免只测首页附近 */
export function pickSample(urls, limit) {
  const list = [...new Set(urls ?? [])];
  if (limit <= 0 || list.length <= limit) return list;
  if (limit === 1) return [list[0]];
  const step = (list.length - 1) / (limit - 1);
  const out = [];
  for (let i = 0; i < limit; i++) {
    out.push(list[Math.round(i * step)]);
  }
  return [...new Set(out)];
}

/**
 * 软 404 探针表：与 detail-gate 真 404 闸覆盖的详情族逐族对齐。
 *
 * 此前审计只探 /site/ 一族，其余族（collections/marketplace/pub/
 * scenes/tags/videos 等）闸失效时回 200 降级壳，审计全绿也发现不了。
 * token 由调用方传入一次（时间戳形态），全族共用防缓存/撞名；
 * 只保留 [a-z0-9-]，避免把任意字符串拼进 URL。
 *
 * layer 区分误报口径：
 * - "syntax"：语法层恒 404（坏页码、offset 不可达），与中枢状态无关，
 *   回非 404 即真回归；
 * - "io"：靠中枢探活判定，中枢抖动时闸 fail-open 放行回软 200——
 *   这是降级期真信号，但文案须与「闸失效」区分，避免误判代码回归。
 *
 * 刻意不探：search/compare/similar/vm（分层口径未定，不按 404 断言）；
 * category 假 ref（整包 doc 回落可能合法放行，只探 offset 语法层）；
 * sites 合法大页码（页面 308 归一，只探坏页码 0）。
 */
export function buildSoft404Probes(token) {
  const t = String(token ?? "").toLowerCase().replace(/[^a-z0-9-]/g, "") || "missing";
  const slug = `seo-audit-missing-${t}`;
  return [
    { family: "site", layer: "io", path: `/site/${slug}` },
    { family: "collections", layer: "io", path: `/collections/${slug}` },
    { family: "marketplace", layer: "io", path: `/marketplace/${slug}` },
    // 作者 key 须合法 hex 格式才走 IO 探活；坏格式只测语法层，测不到探活
    { family: "marketplace-author", layer: "io", path: `/marketplace/author/deadbeef${t.replace(/[^a-f0-9]/g, "")}` },
    { family: "pub", layer: "io", path: `/pub/${slug}` },
    { family: "pub-compare", layer: "io", path: `/pub/compare/${slug}` },
    { family: "scenes", layer: "io", path: `/scenes/${slug}` },
    { family: "scenes-gen", layer: "io", path: `/scenes/gen-${slug}` },
    { family: "tags", layer: "io", path: `/tags/${slug}` },
    { family: "videos-v", layer: "io", path: `/videos/v/${slug}` },
    // offset=(100000-1)*60 远超中枢上限 10000，任何情况下都不存在
    { family: "category-page-offset", layer: "syntax", path: `/category/${slug}/p/100000` },
    { family: "sites-page-syntax", layer: "syntax", path: `/sites/p/0` },
  ];
}

/**
 * robots.txt `*` 组 Disallow 与源码口径对账。
 *
 * 源码 `apps/web-overlay/src/app/robots.ts` 只禁 /admin、/api/、/s/；
 * 其余私密/工具页走页面级 noindex 且刻意不 Disallow——禁抓后爬虫读不到
 * noindex，已进索引的 URL 删不掉。线上曾出现 nginx 静态 robots.txt
 * （2026-12-13 落盘）影子盖住 Next 路由，多出 Disallow: /search 与
 * /videos?*，部署新版也不更新，而旧审计只查 Sitemap/Host 发现不了。
 * 这里把 `*` 组里白名单外的每条 Disallow 都报为冲突；具体 UA 组不误报。
 * @param text robots.txt 全文
 * @returns 冲突的 Disallow 路径列表（去重、保序）
 */
export function findRobotsDisallowConflicts(text) {
  const allowed = new Set(["/admin", "/api/", "/s/"]);
  const conflicts = [];
  let agents = [];
  let seenRule = false;
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const sep = line.indexOf(":");
    if (sep < 0) continue;
    const field = line.slice(0, sep).trim().toLowerCase();
    const value = line.slice(sep + 1).trim();
    if (field === "user-agent") {
      if (seenRule) {
        agents = [];
        seenRule = false;
      }
      agents.push(value);
    } else if (field === "disallow") {
      seenRule = true;
      if (agents.includes("*") && value && !allowed.has(value) && !conflicts.includes(value)) {
        conflicts.push(value);
      }
    } else if (field === "allow" || field === "crawl-delay") {
      seenRule = true;
    }
  }
  return conflicts;
}

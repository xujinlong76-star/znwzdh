/**
 * 采集来源正文解析：RSS/Atom/Sitemap/网页链接提取。
 * XML 使用窄范围标签扫描，不解析 DTD/外部实体；输出 URL 仍须经 guardedFetch 校验。
 */
export interface CrawlDiscoveredItem { url: string; title: string | null; description: string | null; }

function decodeXml(value: string): string {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"').replace(/&apos;|&#39;/gi, "'").replace(/&amp;/gi, "&"); // &amp; 最后解码：&amp;lt; 只解一次成 &lt;，防二次解码
}
function plainText(value: string, max = 500): string {
  return decodeXml(value).replace(/<script\b[^>]*>[\s\S]*?<\/script[^>]*>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, max) || "";
}
function tagValue(block: string, tag: string): string | null {
  const match = new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + "\\s*>", "i").exec(block);
  return match?.[1] ? plainText(match[1]) : null;
}
function safeHttpUrl(raw: string, baseUrl: string): string | null {
  try {
    const url = new URL(decodeXml(raw).trim(), baseUrl);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null;
    url.hash = ""; return url.toString();
  } catch { return null; }
}
export function parseSitemapItems(body: string, baseUrl: string, limit = 50): CrawlDiscoveredItem[] {
  if (!/<(?:[\w.-]+:)?(?:urlset|sitemapindex)\b/i.test(body)) return [];
  const blocks = body.match(/<(?:[\w.-]+:)?(?:url|sitemap)\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?(?:url|sitemap)\s*>/gi) ?? [];
  const out: CrawlDiscoveredItem[] = [];
  for (const block of blocks) {
    const loc = tagValue(block, "loc"); const url = loc ? safeHttpUrl(loc, baseUrl) : null;
    if (url) out.push({ url, title: null, description: null });
    if (out.length >= Math.max(1, limit)) break;
  }
  return out;
}
export function parseFeedItems(body: string, baseUrl: string, limit = 50): CrawlDiscoveredItem[] {
  const blocks = body.match(/<(?:item|entry)\b[^>]*>[\s\S]*?<\/(?:item|entry)\s*>/gi) ?? [];
  const out: CrawlDiscoveredItem[] = [];
  for (const block of blocks) {
    const title = tagValue(block, "title");
    let rawLink = tagValue(block, "link");
    if (!rawLink) {
      const links = [...block.matchAll(/<link\b([^>]*)>/gi)];
      const alternate = links.find((match) => /\brel\s*=\s*["']alternate["']/i.test(match[1] ?? ""));
      const selected = alternate ?? links[0];
      rawLink = selected ? /\bhref\s*=\s*["']([^"']+)["']/i.exec(selected[1] ?? "")?.[1] ?? null : null;
    }
    const url = rawLink ? safeHttpUrl(rawLink, baseUrl) : null;
    if (!title || !url) continue;
    out.push({ url, title, description: tagValue(block, "description") ?? tagValue(block, "summary") ?? tagValue(block, "content") });
    if (out.length >= Math.max(1, limit)) break;
  }
  return out;
}
export function parsePageItem(body: string, url: string): CrawlDiscoveredItem {
  const title = tagValue(body, "title");
  const description = /<meta\b[^>]*(?:name|property)\s*=\s*["'](?:description|og:description)["'][^>]*content\s*=\s*["']([^"']*)["'][^>]*>/i.exec(body)?.[1]
    ?? /<meta\b[^>]*content\s*=\s*["']([^"']*)["'][^>]*(?:name|property)\s*=\s*["'](?:description|og:description)["'][^>]*>/i.exec(body)?.[1] ?? null;
  return { url, title, description: description ? plainText(description) : null };
}


/** robots.txt 通配符匹配：分段顺序扫描，避免远端规则触发正则灾难性回溯。 */
export function robotsPatternMatches(pattern: string, path: string, anchored: boolean): boolean {
  const segments = pattern.split("*");
  const first = segments[0] ?? "";
  if (!path.startsWith(first)) return false;
  let pos = first.length;
  for (let i = 1; i < segments.length; i++) {
    const segment = segments[i] ?? "";
    if (segment === "") continue;
    const isLast = i === segments.length - 1;
    if (anchored && isLast) return path.endsWith(segment) && path.length - segment.length >= pos;
    const found = path.indexOf(segment, pos);
    if (found < 0) return false;
    pos = found + segment.length;
  }
  if (anchored && segments.length === 1) return path.length === first.length;
  return true;
}


/**
 * robots 路径通配匹配（`*` 任意串、末尾 `$` 锚定全长、无 `$` 前缀语义）。
 *
 * 绝不能把规则拼成 RegExp 再 test：robots.txt 由被采集站点控制，
 * `Disallow: /*a*a*a*…*b` 这类多星规则对长路径是灾难性回溯，同步
 * 执行会卡死整个 API 事件循环（远程内容驱动的 ReDoS）。这里按 `*`
 * 切段后用 indexOf 顺序推进，复杂度 O(段数 × 路径长)，无回溯。
 */
export function robotsPatternMatches(pattern: string, path: string, anchored: boolean): boolean {
  const segments = pattern.split("*");
  // 首段必须从路径开头匹配（robots 规则恒为前缀语义）
  const first = segments[0] ?? "";
  if (!path.startsWith(first)) return false;
  let pos = first.length;
  for (let i = 1; i < segments.length; i++) {
    const segment = segments[i] ?? "";
    if (segment === "") continue; // 连续/尾随 `*`
    const isLast = i === segments.length - 1;
    if (anchored && isLast) {
      // 锚定时末段必须恰好收尾，且起点不早于已推进位置
      return path.endsWith(segment) && path.length - segment.length >= pos;
    }
    const found = path.indexOf(segment, pos);
    if (found < 0) return false;
    pos = found + segment.length;
  }
  // 无通配且锚定：全长相等；有通配且锚定但末段为空（pattern 以 * 结尾）：
  // 前缀已匹配即全长可达。其余（非锚定）前缀匹配成立即可。
  if (anchored && segments.length === 1) return path.length === first.length;
  return true;
}

/**
 * 按 robots.txt 的 User-agent 分组与最长路径匹配规则判定是否允许抓取。
 * Allow/Disallow 同长度时 Allow 优先；空 Disallow 不构成限制。
 */
export function isRobotsAllowed(robotsTxt: string, targetUrl: string, userAgent = "NavHubBot"): boolean {
  let target: URL;
  try { target = new URL(targetUrl); } catch { return false; }
  if (target.protocol !== "http:" && target.protocol !== "https:") return false;
  if (target.username || target.password) return false;
  const path = target.pathname + target.search;
  const wantedAgent = userAgent.toLowerCase();
  type Rule = { allow: boolean; path: string };
  const groups: Array<{ agents: string[]; rules: Rule[] }> = [];
  let current: { agents: string[]; rules: Rule[] } | null = null;
  let sawRule = false;
  for (const rawLine of robotsTxt.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!current || sawRule) {
        current = { agents: [], rules: [] };
        groups.push(current);
        sawRule = false;
      }
      current.agents.push(value.toLowerCase());
    } else if ((key === "allow" || key === "disallow") && current && value) {
      current.rules.push({ allow: key === "allow", path: value });
      sawRule = true;
    }
  }
  const specificGroups = groups.filter((group) => group.agents.some((agent) =>
    agent !== "*" && agent.length > 0 && wantedAgent.includes(agent)));
  const matching = specificGroups.length
    ? specificGroups
    : groups.filter((group) => group.agents.includes("*"));
  const rules = matching.flatMap((group) => group.rules);
  let best: Rule | null = null;
  for (const rule of rules) {
    const anchored = rule.path.endsWith("$");
    const pattern = anchored ? rule.path.slice(0, -1) : rule.path;
    if (!robotsPatternMatches(pattern, path, anchored)) continue;
    const specificity = rule.path.replace(/[*$]/g, "").length;
    const bestSpecificity = best ? best.path.replace(/[*$]/g, "").length : -1;
    if (!best || specificity > bestSpecificity ||
      (specificity === bestSpecificity && rule.allow && !best.allow)) best = rule;
  }
  return best?.allow ?? true;
}

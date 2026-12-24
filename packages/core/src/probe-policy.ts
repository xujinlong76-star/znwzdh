/**
 * 探活判定的**唯一事实源**。
 *
 * 背景（真实缺陷）：同一个问题「这个 URL 算不算活着」在本仓被写了三遍——
 *   1. `apps/api/src/plugin-audit.ts` 的 `BLOCKED_BY_BOT_STATUSES` + `summarizeProbes`
 *   2. `apps/api/src/routes/plugin-audit.ts` 的 `classifyProbeFailure` / `classifyProbeStatus`
 *   3. `packages/core/src/url-deep-diagnose.ts` 的 5xx / 机器人拦截 / 4xx 三个分支
 *
 * 三套口径各自演化，就出现了「超时判死」和「5xx 判死」两次事故：候选列表说
 * 「不可达（站点已确认下线）」，深检却说「服务端异常，可能维护或过载」。
 *
 * 这里把判定收敛成一张表。三个消费方都只做「读结论 + 翻译成本层词汇」，
 * 不再各自判断。新增状态码或异常类型时**只改这一个文件**。
 *
 * 口径（与全仓三分类一致）：
 *   - 只有「页面确定不存在」才允许说死：404 / 410 / 451、域名不解析、端口拒绝、
 *     证书无效、跳转成环、SSRF 拒绝；
 *   - 超时、连接中断、5xx、其余 4xx 都是「没测准 / 此刻不可用」，一律 unverified，
 *     文案里必须写明「不等于站点已死」，避免被读成死亡通知。
 */

/** 探活结论的原子分类 */
export type ProbeOutcomeKind =
  | "ok" // 2xx/3xx 且内容未判定为异常
  | "blocked" // 存活但拒绝爬虫（WAF/风控）
  | "parked" // 域名停放 / 软 404（内容层证据）
  | "dead" // 已确认失效
  | "unverified" // 没测准：超时、连接中断、4xx 拒绝
  | "server-error"; // 5xx：服务端此刻异常

export interface ProbeOutcome {
  kind: ProbeOutcomeKind;
  /** 面向运营的中文原因。禁止外露原始 err.message（含内部地址与英文堆栈） */
  reason: string;
  /** HTTP 状态码（有响应时才有；无响应路径显式写 undefined） */
  status?: number | undefined;
}

/** 候选平替的四档（+ 已死），面板与排序共用 */
export type CandidateGrade = "verified" | "blocked" | "unverified" | "suspicious" | "dead";

/**
 * 「服务端活着、只是拒绝爬虫」的状态码。
 *
 * 401 未授权 / 403 禁止 / 405 方法不允许 / 412 前置条件失败 / 429 限流 / 418 茶壶。
 * 418 之所以算：Cloudflare/Akamai 一类 WAF 常拿它回应「我识别出你是爬虫」，
 * 实测 shop.lululemon.com、www.underarmour.com 返回 418，浏览器里完全正常。
 * 400 不算：请求格式错误与风控拦截都会返回 400，无法区分，宁可留给人工复核。
 */
export const BOT_BLOCKED_STATUSES: readonly number[] = [401, 403, 405, 412, 418, 429];

/**
 * health_checks.error 里 bot-blocked 行的前缀（U-13 分层探活的写库口径）。
 *
 * 批量巡检两层都被 WAF/风控拦截时，error 以此前缀开头写 verdict（层数+状态码+
 * “需浏览器层复核”）。它是写路径与读路径（连续失败链豁免、对照表/详情页显示）
 * 共用的信号：改动它要同步改所有按此前缀识别的地方。定义放在这里（探活判定的
 * 唯一事实源），不放在 api 任务文件里——core 的对照组装也要读它。
 */
export const BOT_BLOCKED_ERROR_PREFIX = "BOT_BLOCKED:";

/** 该健康行是不是“站点拒绝巡检抓取”（在线但拒绝我们，不等于死链）。 */
export function isBotBlockedHealthRecord(error: string | null | undefined): boolean {
  return typeof error === "string" && error.startsWith(BOT_BLOCKED_ERROR_PREFIX);
}

/** 「页面确定不存在」的状态码。451 = 因法律原因不可用。 */
export const CONFIRMED_GONE_STATUSES: readonly number[] = [404, 410, 451];

/**
 * 失效语义状态码：404/410/451 + 5xx。5xx 在内是因为连续两轮巡检
 * （天级间隔、两层 UA 都试过）仍 5xx 已是持续不可用证据；单次 5xx
 * 永不单独定性——定性还须连续失败计数达阈值（见 isHardBrokenEvidence
 * 与 health-sentinel 的 CONSECUTIVE_FAILURES_THRESHOLD），且 5xx 只在
 * status 已 broken 时才进失效证据文案（dead-link brokenSiteNotice）。
 */
export function isDeadSemanticStatus(status: number | null | undefined): boolean {
  if (typeof status !== "number" || !Number.isFinite(status)) return false;
  return CONFIRMED_GONE_STATUSES.includes(status) || (status >= 500 && status <= 599);
}

/**
 * 本次失败是否满足升 broken 的「硬条件」（149 判定收口）：
 * 连续失败 ≥2 只是必要条件，还须本次失败本身是硬证据——
 *   - 失效语义状态码（404/410/451/5xx）；或
 *   - 探活异常 dead 档（DNS 不解析/拒连/证书无效/重定向成环）；或
 *   - 内容审计 SOFT_404/SUSPICIOUS_PARKED 且置信度 ≥0.9。
 * bot-blocked（401/403/405/412/418/429）、其余 4xx、408、超时/断连
 * （unverified）、corporate/停服公告终点（unverified）永远不是硬条件：
 * 它们只进连续失败计数（bot-blocked 连计数都清零），永不单独把站
 * 标 broken。此前 shouldBreak 只看计数，超时两次即 broken、与前端
 * siteHealthState 的 dead 硬条件分叉，本函数是两边共用的收口。
 */
export function isHardBrokenEvidence(input: {
  httpStatus?: number | null | undefined;
  outcomeKind?: ProbeOutcomeKind | undefined;
  auditStatus?: string | undefined;
  auditConfidence?: number | undefined;
}): boolean {
  if (isBotBlockedStatus(input.httpStatus ?? Number.NaN)) return false;
  if (input.outcomeKind === "blocked" || input.outcomeKind === "unverified") return false;
  if (isDeadSemanticStatus(input.httpStatus)) return true;
  if (input.outcomeKind === "dead" || input.outcomeKind === "server-error") return true;
  if (
    (input.auditStatus === "SOFT_404" || input.auditStatus === "SUSPICIOUS_PARKED") &&
    (input.auditConfidence ?? 0) >= 0.9
  ) {
    return true;
  }
  return false;
}

// 该 HTTP 状态码是否属于机器人拦截（401/403/405/412/418/429）
export function isBotBlockedStatus(status: number): boolean {
  return BOT_BLOCKED_STATUSES.includes(status);
}

/**
 * HTTP 状态码 → 探活结论。1xx–3xx 返回 null：不是失败，交回调用方继续做内容判定。
 *
 * 注意顺序：机器人拦截必须先于「≥400」判断，否则 403 会被算成一次普通 4xx，
 * 把「WAF 挡我」写成「请求被拒绝」。
 */
export function classifyProbeStatus(status: number): ProbeOutcome | null {
  if (!Number.isFinite(status) || status < 400) return null;

  if (isBotBlockedStatus(status)) {
    return { kind: "blocked", status, reason: `HTTP ${status}：拒绝爬虫，无法验证内容` };
  }
  if (CONFIRMED_GONE_STATUSES.includes(status)) {
    return { kind: "dead", status, reason: `HTTP ${status}：页面不存在或已下线` };
  }
  if (status >= 500) {
    return {
      kind: "server-error",
      status,
      reason: `HTTP ${status}：服务端暂时不可用，未能确认可用性（不等于站点已死）`,
    };
  }
  if (status === 408) {
    return { kind: "unverified", status, reason: "HTTP 408：服务端等待请求超时，未能确认可用性" };
  }
  return { kind: "unverified", status, reason: `HTTP ${status}：请求被目标拒绝，未能确认可用性` };
}

/**
 * 企业站终点（U-429）：301/302 把请求从原站带到 corporate/企业站域名时，
 * 终点回的 200 只是企业官网/投资者关系页，不是原站内容——京东 www.jd.com
 * 从海外出口 IP 访问时 301 到 corporate.jd.com/home 即是此例（终点 686 字节
 * JoyGen 壳页，无一件商品）。这类终点不得判「存活」：记 unverified（未证实），
 * 需浏览器层复核。
 *
 * 只在「换了域名」时触发：终点与原站同域（corporate.example.com 本就是该站
 * 官网）不算；终点域名以 `corporate.` 开头或含 `.corporate.` 段即算企业站。
 * 看的是终点域名，不是 URL 文本：corporate 只出现在路径里不算。
 */
export function corporateTerminalHostname(originalUrl: string, finalUrl: string): string | null {
  try {
    const from = new URL(originalUrl);
    const to = new URL(finalUrl);
    if (to.hostname.toLowerCase() === from.hostname.toLowerCase()) return null;
    const host = to.hostname.toLowerCase();
    if (host === "corporate" || host.startsWith("corporate.") || host.includes(".corporate.")) return host;
    return null;
  } catch {
    return null;
  }
}

/**
 * 301/302 终点为 corporate/企业站域名 → 未证实（未证实 ≠ 存活，需浏览器层复核）。
 * 只看终点域名、不看状态码：终点 200 正是最常见的触发情形（301/302 只是典型
 * 成因，函数本身不校验原始状态码是否为 301/302，也不校验终点状态码）。
 * 终点不是 corporate 域名（同域、其他异域、URL 无法解析）时返回 null，交回
 * 调用方继续做内容判定；状态码仅原样带入结论，不作判定依据。
 */
export function classifyCorporateTerminalRedirect(
  originalUrl: string,
  finalUrl: string,
  status?: number,
): ProbeOutcome | null {
  const host = corporateTerminalHostname(originalUrl, finalUrl);
  if (!host) return null;
  return {
    kind: "unverified",
    status,
    reason: `重定向终点为企业站域名（${host}）：终点返回的只是企业官网内容，未证实原站可用，需浏览器层复核`,
  };
}

/**
 * 停服公告终点（A-15）：产品已死但域名还在，旧入口 301/302 到停服公告页，
 * 终点 200 只是一纸讣告——openai.com/sora 重定向到 Sora 停服公告即是此例。
 * 只看状态码会判「存活」，条目长期挂着死产品。终点页出现强停服信号时记
 * unverified（未证实可用），进连续失败链与治愈提案，由人工确认下架/更新。
 *
 * 误杀防线（三条同时收紧）：
 *   1. 必须真的重定向了（终点 host 或 path 与原站不同；同页新闻提及停服不算）；
 *   2. 强信号 = 标题/h1 命中停服词，或正文命中 ≥2 个不同停服词；
 *   3. 单处弱信号（如更新日志里「旧版 API 已下线」）不触发。
 */
const SHUTDOWN_PHRASES: readonly string[] = [
  "shutting down",
  "shut down",
  "has been discontinued",
  "is being discontinued",
  "discontinuing",
  "discontinue",
  "service has ended",
  "has ended",
  "no longer available",
  "end of life",
  "sunsetting",
  "停服",
  "停止服务",
  "已停止运营",
  "停止运营",
  "服务已终止",
  "已终止服务",
  "关停",
  "服务下线",
];

/**
 * 线性扫描剥 HTML（CodeQL js/polynomial-redos + js/bad-tag-filter 根治）：
 * 旧实现用 `<script[\s\S]*?<\/script>` 一类正则剥标签，攻击者页面塞满
 * 未闭合的 `<script`/`<title` 即可让回溯平方级膨胀，且 `</script >`
 * （结束标签带空格）匹配不到、脚本正文会漏进停服信号判定。
 * 这里逐字符扫描：标签一律跳到下一个 `>`，script/style 整段跳到对应
 * 结束标签（含带空格/属性的写法），全程 O(n)、无回溯。
 */
function stripHtmlText(html: string): string {
  const lower = html.toLowerCase();
  const out: string[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out.push(html.slice(i));
      break;
    }
    out.push(html.slice(i, lt), " ");
    const gt = html.indexOf(">", lt + 1);
    if (gt === -1) break; // 未闭合的 `<...` 到文末：整段丢弃
    const tagHead = lower.slice(lt + 1, gt).trimStart();
    const rawTextTag = tagHead.startsWith("script") ? "script" : tagHead.startsWith("style") ? "style" : null;
    // 标签名后须是空白、/ 或直接结束，避免把 <scriptx> 当 script
    const afterName = rawTextTag ? tagHead.charAt(rawTextTag.length) : "";
    if (rawTextTag && (afterName === "" || afterName === "/" || /\s/.test(afterName))) {
      const close = lower.indexOf(`</${rawTextTag}`, gt + 1);
      if (close === -1) break; // script/style 未闭合：其后全是脚本/样式正文，丢弃
      const closeGt = html.indexOf(">", close + 2);
      if (closeGt === -1) break;
      i = closeGt + 1;
    } else {
      i = gt + 1;
    }
  }
  return out.join("").replace(/\s+/g, " ").trim().toLowerCase();
}

/** 取首个 <tag>...</tag> 的内文（线性扫描，结束标签允许带空格）。 */
function firstTagInner(html: string, tag: string): string {
  const lower = html.toLowerCase();
  let from = 0;
  for (;;) {
    const open = lower.indexOf(`<${tag}`, from);
    if (open === -1) return "";
    const afterName = lower.charAt(open + 1 + tag.length);
    const gt = html.indexOf(">", open + 1);
    if (gt === -1) return "";
    if (afterName === "" || afterName === "/" || /\s/.test(afterName)) {
      const close = lower.indexOf(`</${tag}`, gt + 1);
      if (close === -1) return "";
      return html.slice(gt + 1, close);
    }
    from = gt + 1; // <titlex> 之类同前缀异名标签，继续找
  }
}

function shutdownTextOf(html: string): { title: string; text: string } {
  return {
    title: stripHtmlText(`${firstTagInner(html, "title")} ${firstTagInner(html, "h1")}`),
    text: stripHtmlText(html),
  };
}

export function classifyShutdownRedirect(
  originalUrl: string,
  finalUrl: string,
  htmlBody: string | null | undefined,
  status?: number,
): ProbeOutcome | null {
  if (!htmlBody) return null;
  let redirected = false;
  try {
    const from = new URL(originalUrl);
    const to = new URL(finalUrl);
    const normPath = (p: string) => p.replace(/\/+$/, "") || "/";
    redirected =
      to.hostname.toLowerCase() !== from.hostname.toLowerCase() ||
      normPath(to.pathname) !== normPath(from.pathname);
  } catch {
    return null;
  }
  if (!redirected) return null;

  const { title, text } = shutdownTextOf(htmlBody);
  const titleHits = SHUTDOWN_PHRASES.filter((p) => title.includes(p));
  const bodyHits = SHUTDOWN_PHRASES.filter((p) => text.includes(p));
  if (titleHits.length === 0 && bodyHits.length < 2) return null;

  const evidence = [...new Set([...titleHits, ...bodyHits])].slice(0, 3).join("、");
  return {
    kind: "unverified",
    status,
    reason: `重定向终点疑似停服公告页（命中：${evidence}）：产品可能已停止服务，未证实原站可用，需人工复核下架或更新条目`,
  };
}

export interface ProbeErrorContext {
  /** 本次探测实际耗时（毫秒） */
  elapsedMs: number;
  /** 本次探测的超时上限（毫秒） */
  timeoutMs: number;
  /** 仅用于服务端日志，不会外泄给前端 */
  url?: string;
}

/**
 * 异常 → 探活结论。
 *
 * 顺序有讲究：先认「我方抛出的中文错误」（语义明确），再看底层 errno，
 * 最后才用耗时兜底判超时。耗时判据必须 ≥0.95×上限——很多运行时在超时后
 * 抛的是 `fetch failed` / `socket hang up`，消息里根本没有 timeout 字样。
 */
export function classifyProbeError(err: unknown, ctx: ProbeErrorContext): ProbeOutcome {
  const raw = err instanceof Error ? err.message : String(err);
  const msg = raw.toLowerCase();

  if (raw.includes("DNS 解析失败") || raw.includes("DNS 无结果") || msg.includes("enotfound") || msg.includes("eai_again")) {
    return { kind: "dead", reason: "域名无法解析（域名可能已过期或不存在）" };
  }
  if (raw.includes("重定向次数超过")) {
    return { kind: "dead", reason: "重定向次数过多，浏览器同样会报错" };
  }
  if (raw.includes("受保护网段") || raw.includes("受保护地址") || raw.includes("禁止访问该端口") || raw.includes("仅允许 http")) {
    return { kind: "dead", reason: "目标指向内网或非法地址，已拒绝探测" };
  }
  if (msg.includes("certificate") || msg.includes("ssl") || msg.includes("tls") || msg.includes("self-signed")) {
    return { kind: "dead", reason: "HTTPS 证书无效，浏览器会拦截" };
  }
  if (msg.includes("econnrefused")) {
    return { kind: "dead", reason: "连接被拒绝（目标端口无服务）" };
  }

  const isTimeout =
    ctx.elapsedMs >= ctx.timeoutMs * 0.95 ||
    msg.includes("timeout") ||
    msg.includes("timedout") ||
    msg.includes("aborted");
  if (isTimeout) {
    return {
      kind: "unverified",
      reason: `${(ctx.timeoutMs / 1000).toFixed(1)} 秒内未响应（慢不等于死，建议稍后复检）`,
    };
  }

  // 其余（连接被重置、socket hang up、底层 fetch failed）可能只是网络抖动或对端限速。
  // 原始文本含内部地址，只进服务端日志。url/err 均可含用户可控换行，进日志前
  // 必须 JSON 转义成单行，否则可伪造整行日志（CodeQL js/log-injection #351）。
  if (ctx.url) {
    const safeUrl = JSON.stringify(ctx.url);
    const safeErr = JSON.stringify(raw.slice(0, 200));
    console.warn(`[probe-policy] 未能判定 url=${safeUrl} err=${safeErr}`);
  }
  return { kind: "unverified", reason: "连接中断，未能确认可达性" };
}

const KIND_TO_GRADE: Record<ProbeOutcomeKind, CandidateGrade> = {
  ok: "verified",
  blocked: "blocked",
  parked: "suspicious",
  dead: "dead",
  // 5xx 与超时同级：都不是「确认失效」，只是这一刻没测准
  "server-error": "unverified",
  unverified: "unverified",
};

/** 探活结论 → 候选平替档位 */
export function outcomeToCandidateGrade(kind: ProbeOutcomeKind): CandidateGrade {
  return KIND_TO_GRADE[kind];
}

/** 深检层的 HTTP 结论词汇（null = 交给内容层继续判） */
export type ProbeHttpVerdict = "server-error" | "bot-blocked" | "http-error" | null;

/** 探活结论 → 深检 HTTP 层结论。让深检与候选列表说的是同一件事。 */
export function outcomeToHttpVerdict(kind: ProbeOutcomeKind): ProbeHttpVerdict {
  if (kind === "server-error") return "server-error";
  if (kind === "blocked") return "bot-blocked";
  if (kind === "dead" || kind === "unverified") return "http-error";
  return null;
}

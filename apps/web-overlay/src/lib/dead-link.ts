/**
 * 死链一键 Wayback 存档恢复（纯函数，0 DOM 依赖）。
 *
 * 背景（research #4「死链防御」）：链接会腐烂（20–30% 的链接几年内失效），
 * 「书签只是一个指针，不是副本」。站内已有巡检（health-sentinel 排期 +
 * 服务端可用性探测 + Wayback 自愈接口），但用户侧没有恢复入口：详情页的
 * Wayback 链接用的还是 `*`（最新快照，不是收录时的样子）。
 *
 * 本文件只剩详情页这一条活口径（与 site-health.ts「如实展示」同源）：
 * Wayback 时间戳取「收录/保存日期」：Wayback 会把
 * `web/YYYYMMDDHHMMSS/<url>` 重定向到离该时刻最近的一次抓取，
 * 用户看到的是收录时样子的页面，而不是最新快照（站可能已改版成
 * 停放页）。没有日期时回落到 `*`（最新快照）——仍是一键可达的恢复，
 * 只是不定向到收录时刻。
 *
 * 卡片上的「已失效 · 看存档」徽标已于 2026-11-12 移除（连同判定口径
 * isDeadLinkHealth）：卡片数据来自静态导航 JSON，从没有任何一条带巡检
 * health，首页也不取中枢数据，`nav-<hex>` 的导航 id 与中枢站点的 id
 * 之间又没有可验证的对应关系——徽标在生产里永远画不出来，留着只是死
 * UI。不要凭空猜一个 id 对应关系把它焊回来；若将来有了卡片可用的巡检
 * 生产者，再从 git 历史里恢复徽标与 isDeadLinkHealth（口径曾是：跑过
 * 巡检 + ok === false + 404/410/451/5xx；401/403/429 反爬与无状态码的
 * 探测失败都不算死链）。
 *
 * 2026-11-20（03-livelink-mapping §4.1/§4.3）：hubId 打通后卡片有了
 * 可用的巡检生产者，徽标与 isDeadLinkHealth 按本方案恢复——
 * 注意：本克隆的 git 历史经 rebase 压缩，2026-11-12 的移除提交已不可达
 * （`git log -S isDeadLinkHealth` 无命中），此处是按本文件头引用的旧口径
 * 原文 + 方案 §4.3 请回，不是凭空重写：旧口径（跑过巡检 + ok === false +
 * 404/410/451/5xx；401/403/429 与无状态码不算死链）保持不变，唯一改动
 * 是判定输入改为映射后的 health——函数只认 `siteHealthState()` 的输出
 * （`state === 'dead'`），内部不再直接读原始 ok/httpStatus 做判定。
 * SOFT_404 高置信度（>= 0.9）单次只返“疑似失效 · 看存档”，不返“已失效”：
 * 这一支由 siteHealthState() 落到 `suspect-soft404` 档保证，本函数对它
 * 返回 false。
 *
 * 渲染时不发任何网络请求：动作是用户点击后才打开新标签页（safeWindowOpen），
 * 不做快照有无的预先查询——查询会阻塞渲染、且 Wayback 的「有没有快照」
 * 本来就由它自己在打开后回答（无快照时它会明确告诉用户，而不是我们
 * 替它撒谎说「已恢复」）。
 */
import { buildWaybackSnapshotUrl } from "./wayback-resolver";
import { siteHealthState, type SiteHealthInput, type SiteHealthState } from "./site-health";

/**
 * 死链判定（2026-11-12 旧口径请回，见文件头；唯一改动是判定输入改为
 * 映射后的 health）。
 *
 * 旧口径：跑过巡检 + ok === false + 404/410/451/5xx；401/403/429 反爬
 * 与无状态码的探测失败都不算死链。映射后等价为：`siteHealthState()` 的
 * 输出是 `dead` 档（连续失败 >= 2 且满足 §3.2 第 8 行硬条件）时为真，
 * 其余一切（未巡检 null、疑似档、检测异常）都为假。
 * SOFT_404 高置信度单次落 `suspect-soft404`（“疑似失效 · 看存档”），
 * 本函数对它返回 false，不算死链。
 */
export function isDeadLinkHealth(state: SiteHealthState | null | undefined): boolean {
  return state?.state === "dead";
}

/**
 * 把收录/保存时刻格式化成 Wayback 时间戳 `YYYYMMDDHHMMSS`（UTC）。
 *
 * 输入是毫秒 epoch（库里 createdAt 的单位）或 Date；无效、缺失、非正
 * 的输入返回 null，调用方据此回落到 `*`，不编一个假时间戳。
 */
export function formatWaybackTimestamp(savedAt: number | Date | null | undefined): string | null {
  let date: Date | null = null;
  if (typeof savedAt === "number") {
    // 0 / 负数 / NaN / Infinity 都不是真实的收录时刻：1970-01-01 的时间戳
    // 只会把用户带到 Wayback 建库前的真空地带，宁可回落到 `*`
    if (!Number.isFinite(savedAt) || savedAt <= 0) return null;
    date = new Date(savedAt);
  } else if (savedAt instanceof Date) {
    date = savedAt;
  }
  if (!date || Number.isNaN(date.getTime())) return null;
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

/**
 * 死链一键恢复的 Wayback 链接：`web/<收录时刻或 *>/<规范化后的目标 URL>`。
 *
 * URL 规范化（去 utm/hash）与空输入保护复用 buildWaybackSnapshotUrl：
 * 目标 URL 非法时返回空串，调用方不得打开空标签页。
 */
export function buildDeadLinkWaybackUrl(href: string, savedAt?: number | Date | null): string {
  return buildWaybackSnapshotUrl(href, formatWaybackTimestamp(savedAt) ?? undefined);
}

/**
 * 详情页死链承接判定（轮次32，Dang.ai 生命周期对比后统一口径）：
 * 横幅（Wayback 快照 + 平替入口）与纠错默认勾选只认这一处，三源任一触发——
 * ① 库内 status 已标 broken；② 服务端巡检已判 dead 档（连续失败 >= 2 的
 * 硬条件，见 siteHealthState）；③ 用户本机测速不可达。
 * 此前详情页只认 ①③：巡检已判「已失效」但 status 仍 active 时，徽标报死、
 * 横幅与平替回退却不出现，口径分叉。疑似档（单次失败/软404/停放）与
 * 反爬档（401/403/429）永不触发——误标停服的信任损失高于漏标，
 * 与 isDeadLinkHealth 的保守口径一致。
 */
export function isDetailDeadLink(input: {
  status?: string | null | undefined;
  healthState?: SiteHealthState | null | undefined;
  livePingReachable?: boolean | null | undefined;
}): boolean {
  if (input.status === "broken") return true;
  if (isDeadLinkHealth(input.healthState)) return true;
  return input.livePingReachable === false;
}

/**
 * 承接目标「可用」宣称门槛（149 §5）：carryover「下方平替仍可正常使用」
 * 仅当至少一条平替/同类目标实测可用时才可宣称。可用 = status 明确
 * active（broken/archived/pending/缺失一律剔除，不拿缺席当可用）且巡检
 * 档 accessible 且 lastCheckedAt 在 7 天新鲜窗内（与 health_fresh 同窗；
 * stale/未巡检/反爬/疑似/dead/未来时间戳都不冒充可用）。目标自身存活
 * 未证实时文案降档为「下方列有…」，只给入口不给可用结论。
 */
export interface CarryoverTargetLike {
  status?: string | null | undefined;
  health?: SiteHealthInput | null | undefined;
}

export const CARRYOVER_FRESH_MS = 7 * 86_400_000;

export function hasUsableCarryoverTarget(
  targets: readonly CarryoverTargetLike[] | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!targets || !Number.isFinite(nowMs)) return false;
  return targets.some((target) => {
    if (target.status !== "active") return false;
    const checkedAt = target.health?.lastCheckedAt;
    if (typeof checkedAt !== "number" || !Number.isFinite(checkedAt) || checkedAt <= 0) return false;
    const ageMs = nowMs - checkedAt;
    if (ageMs < 0 || ageMs > CARRYOVER_FRESH_MS) return false;
    return siteHealthState(target.health)?.state === "accessible";
  });
}

/** broken 明示文案：标题恒定，证据/承接文案按真实巡检与实际存在性分级。 */
export interface BrokenSiteNotice {
  headline: string;
  evidence: string | null;
  /** metadata 摘要前缀：只有确有平替才宣称「可用平替」。 */
  summary: string;
  /** 横幅承接句：按平替/同类实际存在分级，无承接时只指历史快照。 */
  carryover: string;
}

/** 失效语义状态码（与 site-health isDeadLinkStatus 同口径）：404/410/451/5xx。 */
function isBrokenEvidenceStatus(httpStatus: number | null | undefined): boolean {
  if (typeof httpStatus !== "number" || !Number.isFinite(httpStatus)) return false;
  return (
    httpStatus === 404 ||
    httpStatus === 410 ||
    httpStatus === 451 ||
    (httpStatus >= 500 && httpStatus <= 599)
  );
}

/**
 * broken 失效站明示判定（2026-12-23 拍板：保留收录、不加 noindex，
 * 与 pending/archived 的 noindex 分工；代价是页面必须明说已失效）。
 *
 * 只认库内 status=broken 这一已定性标记——巡检 dead 档但 status 仍
 * active 的站走 isDetailDeadLink 的既有横幅，不在此升级为「已失效」
 * 定性。
 *
 * 证据分级：只在 httpStatus 为失效语义（404/410/451/5xx）或已巡检
 * （lastCheckedAt 有值）且 ok=false 时呈现。200 是正常响应、401/403/429
 * 是反爬/登录墙/限流，都不作失效证据——ok=false 时只写「巡检未通过」、
 * 不把这类状态码写进证据；只有巡检日期而无失效语义时 evidence=null，
 * 日期本身不是失效证据。未巡检时 ok=false 是列默认值（site-health
 * 单一状态源），不得读成巡检失败。证据缺失时调用方只说「已标记为
 * 失效」，不编日期、不编原因。
 *
 * 文案分级：hasAlternatives / hasRelated 必须是调用方实测的实际存在性
 * （关系平替/兜底平替、同类候选），缺省按不存在处理——无平替不宣称
 * 「可用平替」，无同类不宣称同类承接，metadata 层拿不到存在性时
 * 自然落到无承接档。存在性之上再分一档（149 §5）：alternativesUsable /
 * relatedUsable 须由 hasUsableCarryoverTarget 实测目标存活后传入，缺省
 * 按未证实处理——只有入口宣称（「平替入口/下方列有平替」），不写
 * 「可用/仍可正常使用」。
 */
export function brokenSiteNotice(input: {
  status?: string | null | undefined;
  health?: {
    ok?: boolean | null | undefined;
    lastCheckedAt?: number | null | undefined;
    httpStatus?: number | null | undefined;
  } | null | undefined;
  hasAlternatives?: boolean | undefined;
  hasRelated?: boolean | undefined;
  /** 至少一条平替目标实测可用（hasUsableCarryoverTarget）；缺省未证实。 */
  alternativesUsable?: boolean | undefined;
  /** 至少一条同类目标实测可用（hasUsableCarryoverTarget）；缺省未证实。 */
  relatedUsable?: boolean | undefined;
}): BrokenSiteNotice | null {
  if (input.status !== "broken") return null;
  const checkedAt = input.health?.lastCheckedAt;
  const checked =
    typeof checkedAt === "number" && Number.isFinite(checkedAt) && checkedAt > 0
      ? checkedAt
      : null;
  const httpStatus = input.health?.httpStatus;
  const deadStatus = isBrokenEvidenceStatus(httpStatus);
  const checkedFailure = checked !== null && input.health?.ok === false;
  let evidence: string | null = null;
  if (deadStatus || checkedFailure) {
    const parts: string[] = [];
    if (checked !== null) {
      const day = new Date(checked).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });
      parts.push(`最近一次巡检于 ${day} 完成`);
    }
    // 只有失效语义状态码进证据；ok=false + 200/403 等只报巡检未通过
    parts.push(deadStatus ? `返回 HTTP ${httpStatus}` : "巡检未通过");
    evidence = parts.join("，");
  }
  const summary =
    input.hasAlternatives && input.alternativesUsable
      ? "该站点已失效，本页保留存档信息与可用平替。"
      : input.hasAlternatives
        ? "该站点已失效，本页保留存档信息与平替入口。"
        : input.hasRelated
          ? "该站点已失效，本页保留存档信息与同类站点。"
          : "该站点已失效，本页保留存档信息。";
  const carryover =
    input.hasAlternatives && input.alternativesUsable
      ? "本页保留收录信息，下方平替仍可正常使用。"
      : input.hasAlternatives
        ? "本页保留收录信息，下方列有平替，可逐个查看其当前状态。"
        : input.hasRelated && input.relatedUsable
          ? "本页保留收录信息，下方同类站点仍可正常使用。"
          : input.hasRelated
            ? "本页保留收录信息，下方列有同类站点，可逐个查看其当前状态。"
            : "本页保留收录信息，可查看历史网页快照。";
  return { headline: "该站点已失效", evidence, summary, carryover };
}

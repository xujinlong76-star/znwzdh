/**
 * 插件市场的表示层辅助（与路由注册解耦）。
 *
 * 从 routes/plugins.ts 抽出的纯函数：徽章 SVG 渲染、身份提取、公共序列化。
 * 它们不依赖 Fastify 实例，抽离后可单测、也让路由文件只保留「端点编排」。
 */
import type { FastifyReply } from "fastify";
import { isAdminScope, notFound, requestIdentityOf, identityTrusted } from "./shared.ts";
import type { AppContext } from "../context.ts";

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

/**
 * 转义 XML 特殊字符（徽章 SVG 用）。
 * @param unsafe 原始文本
 * @returns 转义后文本
 */
export function escapeXml(unsafe: string): string {
  return unsafe.replace(/[<>&'"]/g, (c) => {
    switch (c) {
      case "<": return "&lt;";
      case ">": return "&gt;";
      case "&": return "&amp;";
      case "'": return "&apos;";
      case '"': return "&quot;";
      default: return c;
    }
  });
}

// 估算文本像素宽：CJK 12px、窄字符 4.5px、其余 7px（徽章 SVG 布局用）
function calcTextWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    if (/[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/.test(ch)) {
      width += 12;
    } else if (/[ijlI1:.]/.test(ch)) {
      width += 4.5;
    } else if (/[A-Z%@#&]/.test(ch)) {
      width += 8;
    } else {
      width += 6.5;
    }
  }
  return Math.ceil(width);
}

/**
 * 渲染 shields 风格徽章 SVG：左右两段文字 + 颜色校验（非法色回退 #4c1）。
 * @param leftText 左段文本
 * @param rightText 右段文本
 * @param rightColor 右段颜色
 * @returns SVG 字符串
 */
export function renderBadgeSvg(leftText: string, rightText: string, rightColor: string): string {
  const safeColor = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})$/.test(rightColor) ? rightColor : "#4c1";
  const leftPadding = 12;
  const rightPadding = 12;
  const leftContentWidth = calcTextWidth(leftText);
  const rightContentWidth = calcTextWidth(rightText);
  const leftWidth = leftContentWidth + leftPadding;
  const rightWidth = rightContentWidth + rightPadding;
  const totalWidth = leftWidth + rightWidth;

  const leftTextX = Math.round((leftWidth / 2) * 10);
  const rightTextX = Math.round((leftWidth + rightWidth / 2) * 10);
  const leftTextLength = Math.round(leftContentWidth * 10);
  const rightTextLength = Math.round(rightContentWidth * 10);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="${escapeXml(leftText)}: ${escapeXml(rightText)}">
  <title>${escapeXml(leftText)}: ${escapeXml(rightText)}</title>
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#bbb" stop-opacity=".1"/>
    <stop offset="1" stop-opacity=".1"/>
  </linearGradient>
  <clipPath id="r">
    <rect width="${totalWidth}" height="20" rx="3" fill="#fff"/>
  </clipPath>
  <g clip-path="url(#r)">
    <rect width="${leftWidth}" height="20" fill="#555"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="20" fill="${safeColor}"/>
    <rect width="${totalWidth}" height="20" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="110">
    <text aria-hidden="true" x="${leftTextX}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)" textLength="${leftTextLength}">${escapeXml(leftText)}</text>
    <text x="${leftTextX}" y="140" transform="scale(.1)" fill="#fff" textLength="${leftTextLength}">${escapeXml(leftText)}</text>
    <text aria-hidden="true" x="${rightTextX}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)" textLength="${rightTextLength}">${escapeXml(rightText)}</text>
    <text x="${rightTextX}" y="140" transform="scale(.1)" fill="#fff" textLength="${rightTextLength}">${escapeXml(rightText)}</text>
  </g>
</svg>`;
}

/** 插件域从 body/query 的 identity 字段解析终端用户身份（Header/Query/Body userId 回退见 identityOf） */
export interface PluginIdentityRequest {
  body?: unknown;
  query?: unknown;
}

/**
 * 取插件请求身份：与签名 hook 共用同一解析器（Header → Query → Body），防身份混淆。
 * @param req 请求
 * @returns 身份标识或 null
 */
export function extractPluginIdentity(req: PluginIdentityRequest): string | null {
  // 必须与签名 hook 用**同一个**解析器。这里曾先取 body.identity、再取 query.identity，
  // 且截 120 字符，而 hook 校验的是 identityOf（Header → Query → Body，截 64）：
  // 「头里签攻击者自己的身份、body 里塞受害者身份」能通过签名校验，却以受害者身份
  // 执行安装/评价/`/api/plugins/mine`（他人私有草稿会整批读出）。
  return requestIdentityOf(req as never);
}

/**
 * 插件域身份的**唯一可信取用入口**：把「调用方配不配用这个身份」和「身份是什么」绑在一起。
 *
 * 为什么需要它：`NAVHUB_AUTH_REQUIRED=true` 只把门抬到「管理面必须持票」，而插件路由
 * 大多是 `scope:"public"`（访客可浏览/安装/评价），于是无票请求也能带
 * `?identity=<victim>` / body.identity 进来。第二道闸 `NAVHUB_IDENTITY_SECRET`
 * 只在 `NODE_ENV=production` 时才被 security-readiness 要求——也就是说
 * 「开了鉴权、没配签名密钥」这套部署（staging、内网、compose 默认）里，
 * 任何人都能读走他人的私有草稿（`/api/plugins/mine`）、以他人身份发评价/投稿/安装，
 * 靠猜到 `github:<id>` 这类归属串把未上架插件读出来，
 * 甚至用 `resolveLlm(identity)` 借他人存的密钥跑 AI（pre-audit / auto-fix / ai-audit）。
 *
 * 语义刻意不是「一律 403」：无票访客在本项目里是合法的一等公民（前端注释见
 * `navhub-api.ts` 「不带时回退匿名行为」，`/api/hub/*` 代理会给匿名身份签名）。
 * 所以闸门取 `identityTrusted`：开放模式与签名绑定的访客行为完全不变，只有
 * 「鉴权开着 + 签名没配 + 调用方没票」这一格被堵住。被堵时读私有视图的路由
 * 降级为 null（`isOwner`/`myReview` 自然变 false、未上架插件回到 404），
 * 而「以该身份写数据」的路由直接 401——写错人的数据没有可降级的形态。
 */
export function pluginIdentity(ctx: AppContext, req: PluginIdentityRequest): string | null {
  if (!identityTrusted(ctx, req as never)) return null;
  return extractPluginIdentity(req);
}

/**
 * 状态门禁（A-1 口径，A 批复用）：非 published 插件仅作者/管理员可见，
 * 普通访客直接 404。调用方在 getPluginBySlug 之后、读任何插件内容之前调用；
 * 返回 null 表示可见、继续处理，返回 notFound 结果时调用方直接 return 它
 * （响应体与旧的逐处写法完全一致）。
 */
export function denyNonPublishedPlugin(
  ctx: AppContext,
  req: PluginIdentityRequest,
  reply: FastifyReply,
  plugin: { status: string; ownerIdentity?: string | null; slug: string },
): { error: string } | null {
  if (isPluginVisibleToCaller(ctx, req, plugin)) return null;
  return notFound(reply, `插件未上架或不存在: ${plugin.slug}`);
}

/**
 * 同上口径的布尔版，供批量端点逐 slug 过滤用：不可见的 slug 按“从未体检过”
 * 的形态返回，而不是 404（批量接口不对单个 slug 报错，且 404 会泄漏存在性）。
 */
export function isPluginVisibleToCaller(
  ctx: AppContext,
  req: PluginIdentityRequest,
  plugin: { status: string; ownerIdentity?: string | null },
): boolean {
  if (plugin.status === "published") return true;
  const identity = pluginIdentity(ctx, req);
  if (identity && plugin.ownerIdentity && identity === plugin.ownerIdentity) return true;
  if (isAdminScope(ctx, req as never)) return true;
  return false;
}

/**
 * 公共插件序列化：剔除内部归属身份与待审变更说明。
 * ownerKey 可以公开（不可逆哈希），用于作者页 URL。
 * 若 reviewNote 中包含有效的 AI 审核评分，则提取附带 aiAudit 认证标签。
 *
 * 待审新版本（C-2）：pendingVersion / pendingManifest 默认剥离——公开接口
 * 曾把未审核新版的完整清单直接序列化出去，等于未审先发；只有作者本人
 * 或管理员视图（ownerView）才保留（作者中心 / 管理端要靠它展示待审态）。
 */
/**
 * 公共序列化字段白名单（L3，2026-12-11）：此前剔除少数内部字段后
 * `...rest` 全量外发，原始 reviewNote（含 AI 审核 JSON 原文）随公共
 * 响应泄漏，且新增内部列会自动外泄。白名单与 REST 契约
 * （PluginListResponse）对齐；新增公开字段须在此显式登记。
 * reviewNote 原文仅 ownerView 可见，公共视图置 null 保契约形状。
 */
const PUBLIC_PLUGIN_FIELDS = [
  "id", "slug", "kind", "name", "description", "icon", "tags",
  "author", "authorKind", "ownerKey", "license", "homepage",
  "version", "manifest", "status", "reviewedAt",
  "authorVerified", "forkedFromSlug", "remixCount", "source",
  "installCount", "starCount", "reportCount",
  "featured", "featuredRank", "ratingAvg", "reviewCount",
  "createdAt", "updatedAt", "publishedAt",
] as const;

export function publicPlugin<T extends object>(
  pluginInput: T,
  opts: { ownerView?: boolean } = {},
): Record<string, unknown> {
  const plugin = pluginInput as Record<string, unknown>;
  let aiAudit: { score: number; level: string; auditedAt: number } | null = null;
  if (plugin.reviewNote && typeof plugin.reviewNote === "string") {
    try {
      const parsed = JSON.parse(plugin.reviewNote);
      if (typeof parsed.score === "number") {
        aiAudit = {
          score: parsed.score,
          /**
           * level / auditedAt 必须按 REST 契约收敛类型（level:string / auditedAt:number）。
           *
           * reviewNote 是内部 JSON（AI 研判原文 / 驳回备注），公共视图靠
           * `reviewNote = null` 脱敏。但 aiAudit 是从同一份 JSON 派生的公共字段：
           * 若只判 score 就原样透传 level/auditedAt，只要这两个键被写成对象，
           * 内部文本就会借 aiAudit 通道绕过脱敏外泄给匿名访客（实测可复现）。
           * 契约字段一律以类型判定兜底，不透传非契约形态。
           */
          level: typeof parsed.level === "string" ? parsed.level : "safe",
          auditedAt: typeof parsed.auditedAt === "number" ? parsed.auditedAt : 0,
        };
      }
    } catch {}
    // 显式降级（非静默）：审核备注不是合法 JSON：按「无审核信息」处理
  }
  const baseEntries: Array<[string, unknown]> = [];
  for (const field of PUBLIC_PLUGIN_FIELDS) {
    if (field in plugin) baseEntries.push([field, plugin[field]]);
  }
  const base = Object.fromEntries(baseEntries) as Record<string, unknown>;
  // reviewNote 是内部审核备注（驳回理由 / AI 研判原文）：非 ownerView
  // 一律置 null（内容不外泄、契约形状保留，fullscan 白名单口径；
  // rescan 的「剥离字段」与此等价，整合时统一为 null 保契约）。
  base.reviewNote = opts.ownerView ? (plugin.reviewNote ?? null) : null;
  // 作者名回退曾写入 identity 本身（可能邮箱形态）：公共视图掩码存量数据，
  // 与作者页「匿名作者」口径一致；ownerView 保留原值供作者/管理员核对。
  if (!opts.ownerView && plugin.author && plugin.ownerIdentity && plugin.author === plugin.ownerIdentity) {
    base.author = "匿名作者";
  }
  if (opts.ownerView) {
    // B6：驳回快照清单（rejectedManifest）是内部恢复点，任何视图都不外泄；
    // 待审与驳回快照其余字段只在 ownerView（作者/管理员）可见。
    base.pendingChangelog = plugin.pendingChangelog ?? null;
    base.pendingVersion = plugin.pendingVersion ?? null;
    base.pendingManifest = plugin.pendingManifest ?? null;
    base.rejectedVersion = plugin.rejectedVersion ?? null;
    base.rejectedChangelog = plugin.rejectedChangelog ?? null;
    base.rejectedPrevStatus = plugin.rejectedPrevStatus ?? null;
    base.rejectedAt = plugin.rejectedAt ?? null;
    base.rejectedNote = plugin.rejectedNote ?? null;
  }
  return aiAudit ? { ...base, aiAudit } : base;
}

/**
 * 公开评价序列化白名单（2026-12-16 安全审计）：评价整行曾随公开列表外发，
 * identity（可为邮箱/provider id）与治理字段（moderationNote/moderatedBy/
 * reportCount/status）匿名可收割。只保留展示字段；管理端评价走 admin 接口。
 */
const PUBLIC_PLUGIN_REVIEW_FIELDS = [
  "id", "pluginId", "rating", "title", "content", "installedVersion",
  "authorReply", "authorRepliedAt", "helpfulCount", "installedNow",
  "helpfulByMe", "createdAt", "updatedAt",
] as const;

export function publicPluginReview<T extends object>(
  reviewInput: T,
  opts: { ownView?: boolean } = {},
): Record<string, unknown> {
  const review = reviewInput as Record<string, unknown>;
  const entries: Array<[string, unknown]> = [];
  for (const field of PUBLIC_PLUGIN_REVIEW_FIELDS) {
    if (field in review) entries.push([field, review[field]]);
  }
  const out = Object.fromEntries(entries) as Record<string, unknown>;
  // 本人视图（myReview）保留 status：作者要知道自己的评价被隐藏；
  // identity/治理备注仍不外发（本人也不需要经公开接口回读）。
  if (opts.ownView && "status" in review) out.status = review.status;
  return out;
}

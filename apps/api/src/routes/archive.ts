import type { FastifyPluginAsync } from "fastify";
import { sendError, sendRateLimited } from "../error-envelope.ts";
import { safeFetch } from "@navhub/ai";
import type { AppContext } from "../context.ts";
import type { SiteOfflineArchive } from "@navhub/core";
import { siteVisibleToCaller } from "./shared.ts";
import { isPubliclyVisibleSite } from "../storage.ts";
import { OutboundBudget } from "../outbound-budget.ts";

/**
 * 快照复用窗口（24h）。
 *
 * POST /api/sites/:id/archive 是公开端点，每次都会出站抓取原站；没有窗口时
 * 匿名调用方按 20 次/分钟反复「重新捕获」，等于把本服务当免费抓取器。
 * 24h 内的真实抓取结果直接复用，并回 `reused: true` 让调用方知道没有重新出站。
 */
const ARCHIVE_REUSE_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * 合成快照（GET 兜底生成的元数据页）的标记。
 * 它从未出站抓取，复用会让「重新捕获」永远拿不到真实网页内容，因此必须排除在复用之外。
 */
const SYNTHETIC_ARCHIVE_MARKER = 'data-snapshot-origin="metadata"'

/**
 * 匿名 GET/POST 响应字段白名单（2026-12-16 匿名面收口）。
 *
 * 以前响应用 `archive: enriched` + `...enriched` 全展开，仓储若新增内部列
 * （source_ip / internal_note 等）会自动外泄给匿名调用方。改为显式白名单投影：
 * 只有登记过的公开字段才出网，新增内部字段默认不外泄。
 */
const ARCHIVE_PUBLIC_FIELDS = [
  "siteId", "title", "url", "capturedAt", "excerpt", "readTimeMinutes",
  "htmlContent", "byteSize", "tags", "plainText", "contentLength", "meta",
] as const;

function publicArchiveView(archive: ReturnType<typeof enrichArchiveForClient>) {
  // Object.fromEntries 而非变量键赋值：白名单键恒为字面量登记项，
  // 且 fromEntries 对 __proto__ 等键建 own 属性、不触原型链（G4/G5 写侧守卫）。
  return Object.fromEntries(
    ARCHIVE_PUBLIC_FIELDS
      .filter((key) => archive[key] !== undefined)
      .map((key) => [key, archive[key]]),
  );
}

/**
 * 每站保留的快照行数上限（2026-12-16 第二切片）。
 *
 * 为什么需要：GET/POST 每次生成或抓取快照都会 INSERT 新行，失败/降级站不命中
 * 24h 复用，匿名调用方可按 20 次/分钟反复 POST 会让 site_archives 线性增长（每行整页 HTML）。
 * 写入后只保留最新 N 行，旧行在同站点范围内裁剪，避免无界堆积。
 */
export const ARCHIVE_MAX_ROWS_PER_SITE = 3

/** 写入新快照后裁剪该站点的旧行，只保留最新 ARCHIVE_MAX_ROWS_PER_SITE 行。 */
async function pruneOldArchives(ctx: AppContext, siteId: string): Promise<void> {
  await ctx.repo.run(
    `DELETE FROM site_archives WHERE site_id = ? AND id NOT IN (
       SELECT id FROM site_archives WHERE site_id = ? ORDER BY captured_at DESC, id DESC LIMIT ?
     )`,
    [siteId, siteId, ARCHIVE_MAX_ROWS_PER_SITE],
  );
}

/**
 * archive 真实抓取的进程级出站预算（并发 2、120 次/分钟，超限 429 不排队）。
 * 只计真实出站：24h 复用分支在 tryAcquire 之前返回，不消耗预算。
 *
 * 为什么需要：POST /api/sites/:id/archive 是公开端点，24h 复用只挡「真实抓取
 * 成功」的快照；降级壳/超时/失败不缓存，匿名调用方可按 20 次/分钟反复触发
 * 出站抓取并每次 INSERT 新行（无界增长）。路由级 rateLimit 只限请求数，
 * 挡不住「每个请求都要出站」的放大；这里给真实出站一个并发 2、120 次/分钟的
 * 进程级上限，超限直接 429（排队会把压力转成进程内存）。
 */
export const archiveOutboundBudget = new OutboundBudget({
  maxConcurrent: 2,
  maxPerWindow: 120,
  windowMs: 60_000,
});

// 给离线快照补纯文本、内容长度与元数据（供客户端阅读器用）
// 纯派生：仅依赖 htmlContent/title/excerpt/tags/byteSize，append-only 快照无 update 路径
function _enrichArchive(archive: SiteOfflineArchive) {
  const plainText = extractPlainTextFromHtml(archive.htmlContent, archive.title, archive.excerpt);
  return {
    ...archive,
    plainText,
    contentLength: plainText.length || archive.byteSize || archive.htmlContent.length,
    meta: {
      description: archive.excerpt || undefined,
      keywords: Array.isArray(archive.tags) ? archive.tags : [],
    },
  };
}

// memoize：大快照（~200KB）纯文本抽取热态 p50 4.62ms/p95 9.33ms，GET 一族重复 enrich 同一快照命中缓存
const _enrichCache = new Map<string, ReturnType<typeof _enrichArchive>>();

function enrichCacheKey(archive: SiteOfflineArchive): string {
  // htmlContent 占指纹主体（可能 ~200KB），用 djb2 哈希压缩；其余小字段原文拼入
  let hash = 5381;
  const html = archive.htmlContent;
  for (let i = 0; i < html.length; i++) {
    hash = ((hash << 5) + hash + html.charCodeAt(i)) | 0;
  }
  return `${hash}|${archive.title}|${archive.excerpt}|${archive.tags.join(",")}|${archive.byteSize}`;
}

export function enrichArchiveForClient(archive: SiteOfflineArchive) {
  if (_enrichCache.size > 200) _enrichCache.clear();
  const key = enrichCacheKey(archive);
  const cached = _enrichCache.get(key);
  if (cached) return cached;
  const result = _enrichArchive(archive);
  _enrichCache.set(key, result);
  return result;
}

/**
 * GET 响应瘦身（2026-12-16）：?slim=1 时顶层不再重复下发 htmlContent/plainText。
 *
 * 背景：旧响应同时给出 `archive: enriched` 与 `...enriched`，整页 HTML 与纯文本
 * 在顶层和嵌套里各存一份，160KB 快照的 GET 响应达 ~520KB。前端
 * `normalizeArchivePayload` 读 `raw?.archive || raw`，嵌套完整即兼容；
 * 默认响应保持旧契约（顶层仍带全字段，不破坏既有调用方与契约测试）；
 * 调用方显式传 `?slim=1` 时顶层仅保留标量元数据，只从嵌套 archive 读大字段。
 */
function archiveGetResponse(enriched: ReturnType<typeof enrichArchiveForClient>, slim: boolean) {
  // 匿名面字段白名单必须在 slim 之前收口（2026-12-20 P0 修复）：slim 只负责去掉
  // 顶层重复的 htmlContent/plainText，不能绕过 publicArchiveView 把内部列
  // （id/sourceIp/internalNote 等）透传给匿名调用方；嵌套 archive 与顶层都只取 safe。
  const safe = publicArchiveView(enriched);
  const { htmlContent: _html, plainText: _plain, ...scalar } = safe;
  return {
    ok: true,
    archive: safe,
    ...(slim ? scalar : safe),
  };
}

// 注册离线快照路由：取快照与重新捕获（24 小时复用窗口，公开端点限流）
export const archiveRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /**
   * 获取站点的离线快照
   */
  app.get(
    "/api/sites/:id/archive",
    {
      config: {
        scope: "public",
        // 快照体积远大于 rank 推荐结果：30s + ETag（条件请求命中 304），
        // 与同域 rank 端点的 60s 档对齐但更短；未发布站点在 handler 里 404 + no-store。
        cache: { maxAge: 30, etag: true },
        rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 60, timeWindow: "1 minute" },
      },
    },
    async (req, reply) => {
    const { id } = req.params as { id: string };
    // 可见性闸先行（C2-F4）：未发布站点的快照（含已生成的）对公众按不存在
    // 处理，不能因为已有快照就绕过详情页的 pending/archived 过滤。
    const site = await ctx.repo.getSite(id);
    if (!site || !siteVisibleToCaller(ctx, req as never, site)) {
      return sendError(reply, 404, "NOT_FOUND", "Site not found");
    }
    // 未发布站（admin/static 经 canSeeUnpublishedSites 可见）不享缓存额度：
    // 快照响应无身份字段（publicArchiveView 白名单 12 字段），admin 的 200 与
    // 匿名 404 是同一 URL 的不同响应，浏览器私有缓存按 URL 复用会让匿名会话
    // 30s 内命中 admin 的未发布站快照。仅 public 可见才给缓存额度，
    // 未发布站显式 no-store（钩子尊重显式 Cache-Control 不覆盖）。
    if (!isPubliclyVisibleSite(site)) {
      reply.header("cache-control", "no-store");
    }
    const existing = await ctx.repo.getLatestSiteArchive(id);
    const slim = String((req.query as { slim?: unknown } | undefined)?.slim ?? "") === "1";

    if (existing) {
      const enriched = enrichArchiveForClient(existing);
      return archiveGetResponse(enriched, slim);
    }

    const safeSiteUrl = /^https?:\/\//i.test(site.url) ? site.url : "#";

    // 若无现成快照，根据元数据生成初始快照
    const syntheticHtml = `
      <article class="prose max-w-none" ${SYNTHETIC_ARCHIVE_MARKER}>
        <h1>${escapeHtml(site.title)}</h1>
        <p class="lead">${escapeHtml(site.description || "暂无描述信息")}</p>
        <hr/>
        <div class="metadata">
          <p><strong>官方网址：</strong> <a href="${escapeHtml(safeSiteUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(site.url)}</a></p>
          <p><strong>分类：</strong> ${escapeHtml(site.categoryId || "未分类")}</p>
          <p><strong>标签：</strong> ${(site.tags || []).map((t) => escapeHtml(String(t))).join(", ") || "无"}</p>
        </div>
        <section class="mt-4">
          <h2>关于 ${escapeHtml(site.title)}</h2>
          <p>该文档快照由山羊胡 Local-First 离线文档归档引擎于 ${new Date().toLocaleString(undefined, { timeZone: 'Asia/Shanghai' })} 自动生成并存证。</p>
          <p>支持断网离线无损查阅、SingleFile HTML 导出与纯文本 Markdown 提取。</p>
        </section>
      </article>
    `.trim();

    const archive: SiteOfflineArchive = {
      siteId: site.id,
      title: site.title,
      url: site.url,
      capturedAt: Date.now(),
      excerpt: site.description || "离线快照文档",
      readTimeMinutes: Math.max(1, Math.ceil((syntheticHtml.length / 500))),
      htmlContent: syntheticHtml,
      byteSize: Buffer.byteLength(syntheticHtml, "utf8"),
      tags: site.tags || [],
    };

    await ctx.repo.saveSiteArchive(archive);
    await pruneOldArchives(ctx, site.id);
    const enriched = enrichArchiveForClient(archive);
    return archiveGetResponse(enriched, slim);
  });

  /**
   * 触发重新捕获并归档离线快照
   */
  app.post(
    "/api/sites/:id/archive",
    {
      config: {
        scope: "public",
        rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 20, timeWindow: "1 minute" },
      },
    },
    async (req, reply) => {
    const { id } = req.params as { id: string };
    const site = await ctx.repo.getSite(id);

    // 可见性闸（C2-F4）：未发布站点不得被匿名触发出站抓取归档。
    if (!site || !siteVisibleToCaller(ctx, req as never, site)) {
      return sendError(reply, 404, "NOT_FOUND", "Site not found");
    }

    // 24h 内已有真实抓取结果：直接复用，不再出站（合成快照不算，见常量注释）
    const latest = await ctx.repo.getLatestSiteArchive(id);
    if (
      latest &&
      !latest.htmlContent.includes(SYNTHETIC_ARCHIVE_MARKER) &&
      Date.now() - latest.capturedAt < ARCHIVE_REUSE_WINDOW_MS
    ) {
      const enriched = enrichArchiveForClient(latest);
      const safe = publicArchiveView(enriched);
      return {
        ok: true,
        reused: true,
        archive: safe,
        ...safe,
      };
    }

    // 尝试拉取远程轻量网页文本或使用高保真离线模板
    let bodyText = escapeHtml(site.description || "");
    // 出站预算：拿不到额度直接 429 + 统一 quota 包络，不排队。
    if (!archiveOutboundBudget.tryAcquire(1)) {
      const quota = archiveOutboundBudget.quotaSnapshot();
      return sendRateLimited(reply, {
        code: "outbound_budget_exhausted",
        message: "归档出站预算已用尽，请稍后重试",
        quota: { ...quota, retryAfterSeconds: quota.resetAfterSeconds },
      });
    }
    try {
      /**
       * 必须走 safeFetch，不能直接 fetch(site.url)：
       * 这个端点 scope=public，站点 URL 又可由写入方自由指定（canonicalizeUrl 只做归一，
       * 不拦私网）。裸 fetch 等于把「让服务端访问任意地址并把响应存库再公开读出」
       * 的能力暴露给匿名用户（典型目标是 169.254.169.254 云元数据与内网管理台）。
       * safeFetch 把校验通过的 IP pin 到 socket，逐跳重新校验，并保留原有的超时、
       * 非危险显式端口与响应体截断语义。
       */
      const res = await safeFetch(site.url, {
        timeoutMs: 3000,
        maxBytes: 256 * 1024,
        maxRedirects: 2,
        allowPrivateNetworks: ctx.config.fetch.allowPrivateNetworks,
        allowedPorts: null,
        truncateOnLimit: true,
      });
      if (res.status >= 200 && res.status < 300) {
        const text = new TextDecoder().decode(res.body);
        const bodyMatch = text.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
        if (bodyMatch && bodyMatch[1]) {
          // 严格清洗 HTML 标签与属性（防存储型/导出型 XSS）
          bodyText = sanitizeSnapshotHtml(bodyMatch[1]);
        }
      }
    } catch {
      // 容错降级
    } finally {
      // 释放并发槽位；窗口用量不回退（已发生的出站不因失败而消失）。
      archiveOutboundBudget.release();
    }

    const safeSiteUrl = /^https?:\/\//i.test(site.url) ? site.url : "#";

    const htmlContent = `
      <article class="prose max-w-none">
        <h1>${escapeHtml(site.title)}</h1>
        <p class="lead">${escapeHtml(site.description || "")}</p>
        <hr/>
        <div class="metadata">
          <p><strong>原站直达：</strong> <a href="${escapeHtml(safeSiteUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(site.url)}</a></p>
          <p><strong>快照生成时间：</strong> ${new Date().toLocaleString(undefined, { timeZone: 'Asia/Shanghai' })}</p>
        </div>
        <div class="archive-body mt-4">
          ${bodyText || `<p>${escapeHtml(site.title)} 离线核心索引存档已就绪。</p>`}
        </div>
      </article>
    `.trim();

    const archive: SiteOfflineArchive = {
      siteId: site.id,
      title: site.title,
      url: site.url,
      capturedAt: Date.now(),
      excerpt: site.description || "最新离线快照",
      readTimeMinutes: Math.max(1, Math.ceil((htmlContent.length / 500))),
      htmlContent,
      byteSize: Buffer.byteLength(htmlContent, "utf8"),
      tags: site.tags || [],
    };

    await ctx.repo.saveSiteArchive(archive);
    await pruneOldArchives(ctx, site.id);
    const enriched = enrichArchiveForClient(archive);
    const safe = publicArchiveView(enriched);
    return {
      ok: true,
      archive: safe,
      ...safe,
    };
  });
};

// 转义 HTML 特殊字符
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// 还原基础 HTML 实体（用于纯文本提炼）
function unescapeBasicEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'");
}

/**
 * 从清洗后的离线快照 HTML 提炼结构化纯文本段落（供阅读器沉浸模式与 Markdown 导出使用）
 */
export function extractPlainTextFromHtml(html: string, fallbackTitle = "", fallbackExcerpt = ""): string {
  if (!html) {
    return [fallbackTitle ? `# ${fallbackTitle}` : "", fallbackExcerpt].filter(Boolean).join("\n\n");
  }
  const structured = html
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n\n# $1\n\n")
    .replace(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/gi, "\n\n## $1\n\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1\n")
    .replace(/<\/(p|div|section|article|header|tr|blockquote)>/gi, "\n\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  const paragraphs = unescapeBasicEntities(structured)
    .split(/\n{2,}/)
    .map((p) => p.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);

  if (paragraphs.length === 0) {
    return [fallbackTitle ? `# ${fallbackTitle}` : "", fallbackExcerpt].filter(Boolean).join("\n\n");
  }
  return paragraphs.join("\n\n");
}

/**
 * 解码 HTML 数字/命名实体并剔除空白控制符，用于识别绕过型伪协议（如 &#106;avascript:）
 */
function decodeHtmlEntitiesForSchemeCheck(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(Math.min(code, 0x10ffff)) : "";
    })
    .replace(/&#(\d+);?/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(Math.min(code, 0x10ffff)) : "";
    })
    .replace(/&(colon|tab|newline);?/gi, (m) => (m.toLowerCase().startsWith("&colon") ? ":" : ""))
    .replace(/[\u0000-\u0020]+/g, "")
    .toLowerCase();
}

// 判定 URI 属性值是否为危险伪协议（解码实体后比对 javascript: / vbscript: / data: 等）
function isDangerousUriAttrValue(rawVal: string): boolean {
  const unquoted = rawVal.trim().replace(/^["'`]|["'`]$/g, "");
  const normalized = decodeHtmlEntitiesForSchemeCheck(unquoted);
  return (
    normalized.startsWith("javascript:") ||
    normalized.startsWith("vbscript:") ||
    normalized.startsWith("data:") ||
    normalized.startsWith("file:") ||
    normalized.startsWith("blob:")
  );
}

/**
 * 严格清洗离线快照 HTML（防范 <svg onload>, 紧贴引号/斜杠分隔的無空格属性 <img/onerror=...>,
 * 嵌套标签重组 <scr<script></script>ipt>, 实体编码伪协议, srcdoc, 孤立未闭合 <script 等 XSS 向量）
 */
export function sanitizeSnapshotHtml(raw: string): string {
  let current = raw;
  for (let pass = 0; pass < 4; pass++) {
    const next = current
      // 1. 移除 HTML 注释
      .replace(/<!--[\s\S]*?-->/g, "")
      // 2. 移除高危成对标签及其内部全部内容
      .replace(/<(script|style|iframe|frame|frameset|object|embed|applet|form|svg|math|template|noscript|textarea|audio|video)\b[\s\S]*?<\/\1\s*>/gi, "")
      // 3. 兜底移除任何残留的同名开/闭标签或自闭合危险标签（防未闭合 <script src=...> 等绕过）
      .replace(/<\/?\s*(script|style|iframe|frame|frameset|object|embed|applet|form|svg|math|template|noscript|textarea|audio|video|source|track|base|meta|link|input|button|select|option)\b[^>]*>/gi, "")
      // 4. 移除所有内联事件处理器属性（涵盖空格、斜杠 <img/onerror=...> 及紧邻前一个引号 "a"onerror=... 的无空格注入）
      .replace(/(?:[\s/]+|(?<=["'`]))on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|`[^`]*`|[^\s>"'`]+)/gi, " ")
      // 5. 移除 srcdoc / formaction / xlink:href 等可直接注入代码或跳转的属性
      .replace(/(?:[\s/]+|(?<=["'`]))(?:srcdoc|formaction|xlink:href)\s*=\s*(?:"[^"]*"|'[^']*'|`[^`]*`|[^\s>"'`]+)/gi, " ")
      // 6. 清洗 href / src / action / data 属性中的危险伪协议（含 HTML 实体混淆）
      .replace(
        /\b(href|src|action|data)\s*=\s*("[^"]*"|'[^']*'|`[^`]*`|[^\s>"'`]+)/gi,
        (full, attrName: string, rawVal: string) => {
          if (isDangerousUriAttrValue(rawVal)) {
            return attrName.toLowerCase() === "href" ? 'href="#"' : `${attrName}=""`;
          }
          return full;
        }
      );
    if (next === current) break;
    current = next;
  }
  return current.trim();
}

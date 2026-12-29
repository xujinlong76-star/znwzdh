/**
 * 站点纠错上报与复核（升级第 10 条）。
 *
 * 详情页是首个调用方；搜索 P0-4 落地时，它的纠错弹窗调同一个
 * `reportSiteIssue`（`source: 'search'`），不建第二端点、不建第二张表
 * （见附录 B · 第 10 条纠错接口预留）。
 *
 * 红线：上报只进复核队列，绝不直接改数据；匿名可报，不设登录门槛。
 * 限流是防刷的底线（10 次/小时/IP），不用登录换取。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { AppContext } from "../context.ts";
import { sendError } from "../error-envelope.ts";
import { parseIntParam } from "./shared.ts";

export const SITE_REPORT_KINDS = [
  "wrong-description",
  "dead-link",
  "wrong-category",
  "wrong-pricing",
  "wrong-fact",
  "other",
] as const;

export type SiteReportKind = (typeof SITE_REPORT_KINDS)[number];

export const SITE_REPORT_SOURCES = ["site-detail", "search", "peek"] as const;

export type SiteReportSource = (typeof SITE_REPORT_SOURCES)[number];

export const SITE_REPORT_STATUSES = ["open", "in_progress", "resolved", "rejected"] as const;

export type SiteReportStatus = (typeof SITE_REPORT_STATUSES)[number];

const KIND_LABELS: Record<SiteReportKind, string> = {
  "wrong-description": "描述写错",
  "dead-link": "链接打不开",
  "wrong-category": "分类不对",
  "wrong-pricing": "定价不对",
  "wrong-fact": "核验信息不对",
  other: "其它",
};

export const SITE_REPORT_KIND_LABELS = KIND_LABELS;

const ReportBody = z.object({
  kinds: z
    .array(z.enum(SITE_REPORT_KINDS))
    .min(1, "请至少选择一种问题类型")
    // 上限=枚举总数且去重：匿名端点不设上限时，重复元素可把
    // kinds JSON 撑到请求体上限量级落库（存储放大）。
    .max(SITE_REPORT_KINDS.length, "问题类型过多")
    .transform((v) => [...new Set(v)]),
  detail: z
    .string()
    .trim()
    .min(5, "请填写 5–2000 字的具体情况")
    .max(2000, "请填写 5–2000 字的具体情况"),
  contact: z
    .string()
    .trim()
    .max(200)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  source: z.enum(SITE_REPORT_SOURCES),
});

const ReviewBody = z.object({
  status: z.enum(SITE_REPORT_STATUSES),
});

export interface SiteReportRow {
  id: string;
  site_id: string;
  kinds: string;
  detail: string;
  contact: string | null;
  source: string;
  status: string;
  created_at: number;
}

/** DbRow（列值 unknown）→ SiteReportRow：按列语义逐个收窄，不整表断言。 */
function toSiteReportRow(row: Record<string, unknown>): SiteReportRow {
  return {
    id: String(row.id),
    site_id: String(row.site_id),
    kinds: String(row.kinds ?? "[]"),
    detail: String(row.detail ?? ""),
    contact: row.contact == null ? null : String(row.contact),
    source: String(row.source ?? ""),
    status: String(row.status ?? "open"),
    created_at: Number(row.created_at ?? 0),
  };
}

// 行转举报视图：kinds 解析失败时置空，只保留白名单举报类型
function toReport(row: SiteReportRow, site: { title: string; url: string } | null) {
  let kinds: SiteReportKind[] = [];
  try {
    const parsed: unknown = JSON.parse(row.kinds);
    if (Array.isArray(parsed)) {
      kinds = parsed.filter((k): k is SiteReportKind =>
        typeof k === "string" && (SITE_REPORT_KINDS as readonly string[]).includes(k),
      );
    }
  } catch {
    kinds = [];
  }
  return {
    id: row.id,
    siteId: row.site_id,
    siteTitle: site?.title ?? null,
    siteUrl: site?.url ?? null,
    kinds,
    kindLabels: kinds.map((k) => KIND_LABELS[k]),
    detail: row.detail,
    contact: row.contact,
    source: row.source,
    status: row.status,
    createdAt: row.created_at,
  };
}

// 注册站点举报路由：举报提交与处理（公开提交，admin 处理）
export const siteReportRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* -------------------------- 上报（匿名可报） -------------------------- */

  /**
   * 上报站点问题：匿名可报，10 次/小时/IP。
   * siteId 不存在 → 404；kinds 为空 → 400；detail 不在 5–2000 字 → 400。
   * 成功只返回 { ok, id }（附录 B 冻结契约），不直接改任何站点数据。
   */
  app.post(
    "/api/sites/:id/reports",
    {
      config: {
        scope: "public",
        rateLimit: { max: 10, timeWindow: "1 hour" },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const site = await ctx.repo.getSite(id);
      if (!site) {
        return { ...sendError(reply, 404, undefined, "站点不存在"), success: false };
      }
      const body = ReportBody.safeParse(req.body ?? {});
      if (!body.success) {
        return { ...sendError(reply, 400, undefined, body.error.issues[0]?.message ?? "请填写完整的上报信息"), success: false };
      }
      const reportId = randomUUID();
      await ctx.repo.run(
        "INSERT INTO site_reports (id, site_id, kinds, detail, contact, source, status, created_at) VALUES (?,?,?,?,?,?,?,?)",
        [
          reportId,
          site.id,
          JSON.stringify(body.data.kinds),
          body.data.detail,
          body.data.contact,
          body.data.source,
          "open",
          Date.now(),
        ],
      );
      await ctx.repo.audit({
        ip: req.ip,
        actor: "anonymous",
        actorKind: "user",
        action: "site.report",
        target: site.id,
        diff: { reportId, kinds: body.data.kinds, source: body.data.source },
      });
      reply.code(201);
      return { ok: true, id: reportId };
    },
  );

  /* -------------------------- 复核（管理员） -------------------------- */

  /**
   * 复核列表：只读，管理员 scope。status 默认为 open；
   * all 不过滤。按创建时间倒序，limit 默认 50、上限 200。
   */
  app.get(
    "/api/admin/site-reports",
    { config: { scope: "admin", cache: { maxAge: 0 } } },
    async (req, reply) => {
      const q = (req.query ?? {}) as Record<string, string>;
      const requested = q.status ?? "open";
      if (!["open", "in_progress", "resolved", "rejected", "all"].includes(requested)) {
        return { ...sendError(reply, 400, undefined, "无效的状态筛选"), success: false };
      }
      // 小数/Infinity 不得直达 SQL LIMIT/OFFSET（datatype mismatch 500）；
      // offset 另钳上界 100_000，与 parsePagination 同口径（#844）。
      const limit = parseIntParam(q.limit, 50, 1, 200);
      const offset = parseIntParam(q.offset, 0, 0, 100_000);
      const where = requested === "all" ? "" : "WHERE status = ?";
      const params = requested === "all" ? [] : [requested];
      const totalRows = await ctx.repo.raw(
        `SELECT COUNT(*) AS n FROM site_reports ${where}`,
        params,
      );
      const rows = (
        await ctx.repo.raw(
          `SELECT * FROM site_reports ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
          [...params, limit, offset],
        )
      ).map(toSiteReportRow);
      // P1-4A：批量取站点摘要（一条 IN 查询），消除逐行 getSite 的 N+1；
      // 软删/不存在保持 site=null，别名兜底在仓储内完成。
      const summaries = await ctx.repo.getSiteSummariesByIds(rows.map((row) => row.site_id));
      const items = rows.map((row) => toReport(row, summaries.get(row.site_id) ?? null));
      return { ok: true, items, total: totalRows[0]?.n ?? 0, limit, offset };
    },
  );

  /**
   * 复核流转：open → in_progress → resolved / rejected。
   * 只改状态，不动任何站点数据；流转落审计。
   */
  app.patch(
    "/api/admin/site-reports/:id",
    { config: { scope: "admin" } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = ReviewBody.safeParse(req.body ?? {});
      if (!body.success) {
        return { ...sendError(reply, 400, undefined, "无效的状态"), success: false };
      }
      const rows = (await ctx.repo.raw("SELECT * FROM site_reports WHERE id = ?", [id])).map(toSiteReportRow);
      const row = rows[0];
      if (!row) {
        return { ...sendError(reply, 404, undefined, "上报不存在"), success: false };
      }
      if (row.status !== body.data.status) {
        await ctx.repo.run("UPDATE site_reports SET status = ? WHERE id = ?", [
          body.data.status,
          id,
        ]);
        await ctx.repo.audit({
          ip: req.ip,
          actor: req.auth.actor,
          actorKind: req.auth.kind,
          action: "site.report.review",
          target: row.site_id,
          diff: { reportId: id, from: row.status, to: body.data.status },
        });
      }
      return { ok: true, id, status: body.data.status };
    },
  );
};

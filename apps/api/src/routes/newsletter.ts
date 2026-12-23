/**
 * 快讯订阅路由（分发资产种子，战略审计 2026-12-16）。
 *
 * 端点：
 * - POST /api/newsletter/subscribe   发起订阅（双重确认第一步）
 * - GET  /api/newsletter/confirm     确认中间页（只渲染按钮，不改状态）
 * - POST /api/newsletter/confirm     点击按钮后真正确认
 * - GET  /api/newsletter/unsubscribe 退订中间页（只渲染按钮，不改状态）
 * - POST /api/newsletter/unsubscribe 退订（按钮提交 / 一键退订表单）
 * - POST /api/newsletter/status      凭本人令牌自查订阅状态
 *
 * 为什么 GET 不改状态：邮件安全扫描器与链接预取会替用户「点」链接，
 * GET 即确认/退订会让扫描器替人订阅或退订。中间页 + POST 是双重确认
 * 的标准防预取做法；令牌只经邮件传递，页面不回显邮箱。
 *
 * 防滥用：路由限流 + 蜜罐字段 + 统一响应（不泄漏邮箱是否已订阅）；
 * 未确认邮箱不进任何发送名单；本路由不做群发。确认成功后发一封
 * 事务性欢迎信，把退订链接交到订阅者手里（退订令牌此前只生成不下发，
 * 闭环是断的——本轮补上）。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppContext } from "../context.ts";
import { sendError } from "../error-envelope.ts";
import {
  confirmSubscribe,
  normalizeEmail,
  requestSubscribe,
  subscriptionStatus,
  unsubscribe,
  type NewsletterRecord,
  type NewsletterStore,
} from "../newsletter.ts";

function storeOf(ctx: AppContext): NewsletterStore {
  return {
    get: (key) => ctx.repo.getSystemState<NewsletterRecord>(key),
    set: (key, value) => ctx.repo.setSystemState(key, value),
  };
}

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex">` +
    `<title>${title} · 58q8导航</title></head>` +
    `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.7">` +
    `<h1 style="font-size:1.25rem">${title}</h1>${body}` +
    `<p><a href="/">回到58q8导航</a></p></body></html>`;
}

/** 中间页：表单 POST 回同一路径，隐藏域带邮箱与令牌（不进 URL 历史之外的新位置）。 */
function confirmPage(title: string, intro: string, action: string, email: string, token: string, button: string): string {
  return page(
    title,
    `<p>${intro}</p>` +
      `<form method="post" action="${action}">` +
      `<input type="hidden" name="email" value="${esc(email)}">` +
      `<input type="hidden" name="token" value="${esc(token)}">` +
      `<button type="submit" style="font-size:1rem;padding:.5rem 1.25rem;cursor:pointer">${button}</button>` +
      `</form>`,
  );
}

export const newsletterRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;
  const store = storeOf(ctx);

  // 中间页表单是原生 form POST（urlencoded），Fastify 默认只解析 JSON；
  // 在本插件封装域内补解析器，不影响其他路由。邮件一键退订同为此类型。
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => {
      try {
        done(null, Object.fromEntries(new URLSearchParams(typeof body === "string" ? body : "")));
      } catch (err) {
        done(err as Error, undefined);
      }
    },
  );
  const base = () => ctx.config.publicUrl.replace(/\/$/, "");

  const subscribeInput = z.object({
    email: z.string().max(254),
    // 蜜罐：正常表单恒为空，机器人填了就静默丢弃（仍回统一成功形状）
    website: z.string().max(200).optional(),
  });

  app.post(
    "/api/newsletter/subscribe",
    { config: { scope: "public", rateLimit: { max: 5, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const parsed = subscribeInput.safeParse(req.body ?? {});
      if (!parsed.success) return sendError(reply, 400, "BAD_REQUEST", "参数无效");
      const email = normalizeEmail(parsed.data.email);
      if (!email) return sendError(reply, 400, "BAD_REQUEST", "邮箱格式不正确");
      if (parsed.data.website) return reply.code(202).send({ ok: true });

      const outcome = await requestSubscribe(store, email);
      if (outcome.sendConfirmMail && outcome.confirmToken) {
        const q = `email=${encodeURIComponent(email)}&token=${encodeURIComponent(outcome.confirmToken)}`;
        const link = `${base()}/api/newsletter/confirm?${q}`;
        const reject = `${base()}/api/newsletter/unsubscribe?${q}`;
        // 只向订阅者本人发确认信；投递失败不回滚 pending，用户可重新订阅重发。
        // 失败必须留痕（不记邮箱/令牌），否则 SMTP 故障静默吞掉全部确认信；
        // 响应仍统一 202，不泄漏邮箱订阅状态。
        const sent = await ctx.mail.sendMail({
          to: email,
          subject: "确认订阅58q8导航快讯",
          text:
            `你（或有人用这个邮箱）订阅了58q8导航快讯。\n\n` +
            `打开链接并点击按钮确认订阅（48 小时内有效）：\n${link}\n\n` +
            `如果不是你本人操作，忽略这封邮件即可，不会收到任何快讯；` +
            `也可以打开 ${reject} 明确拒绝。`,
        });
        if (!sent.ok) req.log.warn("newsletter confirm mail delivery failed");
      }
      // 统一响应：不泄漏该邮箱此前是否已订阅
      return reply.code(202).send({ ok: true });
    },
  );

  const tokenInput = z.object({
    email: z.string().max(254),
    token: z.string().min(8).max(200),
  });

  app.get(
    "/api/newsletter/confirm",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const parsed = tokenInput.safeParse(req.query ?? {});
      const email = parsed.success ? normalizeEmail(parsed.data.email) : null;
      if (!parsed.success || !email) {
        return reply.code(400).type("text/html").send(page("链接无效", "<p>确认链接不完整，请重新订阅。</p>"));
      }
      return reply
        .type("text/html")
        .send(confirmPage("确认订阅", "点击下面的按钮，确认订阅58q8导航快讯。", "/api/newsletter/confirm", email, parsed.data.token, "确认订阅"));
    },
  );

  app.post(
    "/api/newsletter/confirm",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const parsed = tokenInput.safeParse(req.body ?? {});
      const email = parsed.success ? normalizeEmail(parsed.data.email) : null;
      if (!parsed.success || !email) {
        return reply.code(400).type("text/html").send(page("链接无效", "<p>确认链接不完整，请重新订阅。</p>"));
      }
      const outcome = await confirmSubscribe(store, email, parsed.data.token);
      if (!outcome.ok || !outcome.unsubscribeToken) {
        return reply
          .code(400)
          .type("text/html")
          .send(page("确认失败", "<p>链接已过期或已使用，请重新订阅获取新链接。</p>"));
      }
      // 欢迎信（事务性，非群发）：把退订链接交到订阅者手里，闭环才成立。
      const unsub = `${base()}/api/newsletter/unsubscribe?email=${encodeURIComponent(email)}&token=${encodeURIComponent(outcome.unsubscribeToken)}`;
      const sent = await ctx.mail.sendMail({
        to: email,
        subject: "已订阅58q8导航快讯",
        text:
          `订阅已确认。快讯上线后会发到这个邮箱，每封底部都有退订链接。\n\n` +
          `随时退订：${unsub}\n`,
      });
      if (!sent.ok) {
        // 欢迎信失败时退订令牌明文只剩这一处：库里只有哈希，confirmed 后
        // 重订阅又被短路，不当场给链接用户就被锁死、无自助恢复。确认者
        // 刚凭本人令牌 POST 成功，同一主体，成功页直给退订链接。
        req.log.warn("newsletter welcome mail delivery failed");
        return reply
          .type("text/html")
          .send(page("订阅成功", `<p>已确认订阅58q8导航快讯。欢迎邮件发送失败，请先保存你的退订链接：<a href="${esc(unsub)}">退订链接</a>，随时可退。</p>`));
      }
      return reply
        .type("text/html")
        .send(page("订阅成功", "<p>已确认订阅58q8导航快讯。退订链接已发到你的邮箱，随时可退。</p>"));
    },
  );

  app.get(
    "/api/newsletter/unsubscribe",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const parsed = tokenInput.safeParse(req.query ?? {});
      const email = parsed.success ? normalizeEmail(parsed.data.email) : null;
      if (!parsed.success || !email) {
        return reply.code(400).type("text/html").send(page("链接无效", "<p>退订链接不完整。</p>"));
      }
      return reply
        .type("text/html")
        .send(confirmPage("退订快讯", "点击下面的按钮，退订58q8导航快讯。", "/api/newsletter/unsubscribe", email, parsed.data.token, "确认退订"));
    },
  );

  app.post(
    "/api/newsletter/unsubscribe",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const parsed = tokenInput.safeParse(req.body ?? {});
      const email = parsed.success ? normalizeEmail(parsed.data.email) : null;
      const ok = parsed.success && email ? await unsubscribe(store, email, parsed.data.token) : false;
      // 表单提交（浏览器）回页面，一键退订（邮件客户端 POST）同样拿到 200 页面即可
      const wantsJson = String(req.headers.accept ?? "").includes("application/json");
      if (!ok) {
        if (wantsJson) return sendError(reply, 400, "BAD_REQUEST", "退订链接无效或已退订");
        return reply.code(400).type("text/html").send(page("退订失败", "<p>链接无效或已退订。</p>"));
      }
      if (wantsJson) return { ok: true };
      return reply.type("text/html").send(page("已退订", "<p>你已退订58q8导航快讯，不会再收到快讯邮件。</p>"));
    },
  );

  app.post(
    "/api/newsletter/status",
    { config: { scope: "public", rateLimit: { max: 30, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const parsed = tokenInput.safeParse(req.body ?? {});
      if (!parsed.success) return sendError(reply, 400, "BAD_REQUEST", "参数无效");
      const status = await subscriptionStatus(store, parsed.data.email, parsed.data.token);
      if (!status) return sendError(reply, 404, "NOT_FOUND", "未找到该订阅或令牌无效");
      return { ok: true, status };
    },
  );
};

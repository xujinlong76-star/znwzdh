/**
 * API 面别名与墓碑（成熟度线5-4）：外部直觉路径与真实路由对齐。
 * - /api/brief、/api/hot、/api/drama 是简报/热榜/短剧的直觉入口，
 *   此前未登记在网关被 403 HUB_ROUTE_UNCLASSIFIED，与真实端点
 *   （brief/today、hotlist、drama/unified）口径不一致。现 308 永久
 *   重定向到真实端点（保留 query），不复制第二份实现。
 * - /api/news 快讯已随 #619 删除：410 墓碑如实说明退役与继任入口，
 *   不再空壳 200 total=0 装有数据。
 * openapi/docs 维持 R28 的 read scope（不匿名公开全量路由表），
 * 文档口径在 wiki 同步修正。
 */
import type { FastifyPluginAsync } from "fastify";

// 字面量注册：gen-hub-route-policy 静态扫描 app.get("...")，循环注册会漏登记致网关 403。
const redirect = (to: string) => async (req: { url: string }, reply: { code: (n: number) => { header: (k: string, v: string) => { send: () => unknown } } }) => {
  const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
  return reply.code(308).header("location", to + qs).send();
};

// 注册别名重定向与快讯墓碑路由（公开）
export const aliasRoutes: FastifyPluginAsync<{ ctx: unknown }> = async (app) => {
  app.get("/api/brief", { config: { scope: "public" } }, redirect("/api/brief/today"));
  app.get("/api/hot", { config: { scope: "public" } }, redirect("/api/hotlist"));
  app.get("/api/drama", { config: { scope: "public" } }, redirect("/api/drama/unified"));
  app.get("/api/news", { config: { scope: "public" } }, async (_req, reply) => {
    return reply.code(410).send({
      ok: false,
      code: "NEWS_RETIRED",
      message: "快讯栏目已退役，内容并入每日简报",
      successor: "/api/brief/today",
    });
  });
};

/**
 * 快讯派生（C 管道）助手（W355 · SPEC-NEWS-PILOT §5）。
 *
 * 站点入库/上架时调用，生成「新收录了 X 站」这类**有据可查的事实**，
 * 走 insertDerivedNewsItem 直接 approved（无需人工审核）。
 * 派生写入是**旁路**：失败只记录、不阻断站点入库主流程——快讯栏目空一条
 * 不能让一个正常站点创建变 500。
 */
import { randomUUID } from "node:crypto";
import type { AppContext } from "./context.ts";
import { insertDerivedNewsItem, type NewsItem } from "@navhub/store";

export interface NewSiteNewsInput {
  /** 站点 id（写入 site_ids） */
  id: string;
  title: string;
  url: string;
  summary?: string;
  now?: number;
}

/**
 * 记录一条「新收录站点」快讯。调用方在站点成功入库后触发。
 * 返回写入的 NewsItem；旁路失败时返回 null 并留痕（不抛出给主流程）。
 */
export async function recordNewSiteNews(ctx: AppContext, input: NewSiteNewsInput): Promise<NewsItem | null> {
  if (!input.id || !input.title) return null;
  try {
    const item = await insertDerivedNewsItem(ctx.repo, {
      id: `news-site-${randomUUID().slice(0, 12)}`,
      title: `新收录了 ${input.title.slice(0, 60)}`,
      summary: input.summary ?? "",
      sourceUrl: input.url || null,
      publishedAt: input.now ?? Date.now(),
      tags: ["新收录"],
      derivedFrom: "new-site",
      siteIds: [input.id],
      now: input.now ?? Date.now(),
    });
    return item;
  } catch (err) {
    console.warn("[news] 站点派生快讯写入失败（已跳过，不影响站点入库）", {
      siteId: input.id,
      message: (err as Error)?.message ?? String(err),
    });
    return null;
  }
}

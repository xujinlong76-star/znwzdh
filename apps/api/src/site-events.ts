/**
 * 轻量级站点发布事件总线（Wave 3 P2-2）：
 *   将「站点创建/上架」的异步旁路副作用集中隔离调度（派生快讯 + IndexNow 自动推送），
 *   任一订阅者异常仅记录告警而不阻断主写请求或其他订阅者。
 */
import type { AppContext } from "./context.ts";
import { createCacheStore, type CacheStore } from "./cache-store.ts";
import { notifyIndexNowUrls } from "./indexnow.ts";

const indexNowCaches = new WeakMap<object, CacheStore>();
function indexNowCacheOf(ctx: AppContext): CacheStore {
  let c = indexNowCaches.get(ctx.repo as object);
  if (!c) {
    c = createCacheStore(ctx.repo, ctx.db.dialect, 2000);
    indexNowCaches.set(ctx.repo as object, c);
  }
  return c;
}

export interface PublishedSiteEvent {
  id: string;
  title: string;
  url: string;
}

export async function dispatchSitePublished(
  ctx: AppContext,
  site: PublishedSiteEvent,
  options: {
    siteUrl?: string;
    indexNowKey?: string;
    newsHandler?: (ctx: AppContext, site: PublishedSiteEvent) => Promise<unknown>;
    indexNowHandler?: (urls: readonly string[]) => Promise<unknown>;
  } = {},
): Promise<{ newsOk: boolean; indexNowOk: boolean }> {
  const origin = (options.siteUrl ?? process.env.NAVHUB_SITE_URL ?? "").trim().replace(/\/+$/, "");
  const detailUrl = origin ? `${origin}/site/${encodeURIComponent(site.id)}` : "";

  // 新闻（快讯）模块已随 main 删除（cef039df7）：无 newsHandler 时本订阅者为空操作，
  // 保持 dispatchSitePublished 返回结构与调用方一致（newsOk=true 表示旁路无失败）。
  const runNews = options.newsHandler
    ? options.newsHandler(ctx, site)
    : Promise.resolve();

  const runIndexNow = options.indexNowHandler
    ? options.indexNowHandler(detailUrl ? [detailUrl] : [])
    : detailUrl
      ? notifyIndexNowUrls([detailUrl], {
          siteUrl: origin,
          indexNowKey: options.indexNowKey,
          cache: indexNowCacheOf(ctx),
        })
      : Promise.resolve({ submitted: 0, skipped: "unconfigured" });

  // Phase C：将「待找匹配通知」统一并入站点发布事件总线（覆覆盖后台建站/MCP导入/投稿通过全通道；内部已幂等）
  const runWanted =
    typeof ctx.repo.matchWantedSearches === "function"
      ? ctx.repo.matchWantedSearches({ id: site.id, title: site.title, url: site.url }).catch(() => {})
      : Promise.resolve();

  const [newsRes, indexRes] = await Promise.allSettled([runNews, runIndexNow, runWanted]);
  if (newsRes.status === "rejected") {
    console.warn("[site-events] 派生快讯失败:", newsRes.reason instanceof Error ? newsRes.reason.message : String(newsRes.reason));
  }
  if (indexRes.status === "rejected") {
    console.warn("[site-events] IndexNow 推送失败:", indexRes.reason instanceof Error ? indexRes.reason.message : String(indexRes.reason));
  }
  return {
    newsOk: newsRes.status === "fulfilled",
    indexNowOk: indexRes.status === "fulfilled",
  };
}

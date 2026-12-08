/**
 * 短剧定时采集任务的精确主机名白名单与安全抓取入口。
 *
 * 与热榜 HOTLIST_TRUSTED_HOSTS（U-284 / R67）同口径：
 *  - 仅从代码内固定短剧数据源 URL 派生主机名（www.soduanju.com、www.zongyimi.com），
 *    绝不接受用户输入 URL；
 *  - 经 defineTrustedHosts 品牌类型构造，仅在透明出口网关把公网域名解析成
 *    198.18.0.0/15 合成地址时放行该段，连接级 pinning / 协议 / 端口 / 响应体上限 /
 *    重定向逐跳校验全部保留；
 *  - 独立于 HOTLIST_TRUSTED_HOSTS，互不污染热榜注册表守卫。
 */
import { defineTrustedHosts, guardedFetch } from "@navhub/ai";
import type { AppContext } from "../context.ts";
import type { HotlistFetch } from "../hotlist/refresh.ts";
import { YUYUE_URL } from "./calendar.ts";
import { RANKING_LISTS } from "./ranking-lists.ts";

const STATIC_DRAMA_SOURCE_URLS = [
  YUYUE_URL,
  ...RANKING_LISTS.map((r) => r.url),
  "https://www.zongyimi.com/",
] as const;

export const DRAMA_TRUSTED_HOSTS: ReadonlySet<string> = new Set(
  STATIC_DRAMA_SOURCE_URLS.map((u) => new URL(u).hostname.toLowerCase()),
);

/** 短剧三任务专用 SSRF 安全抓取（仅豁免固定短剧源在 198.18/15 网关段的误拦）。 */
export function makeGuardedDramaFetch(ctx: AppContext): HotlistFetch {
  return async (url, headers) => {
    const res = await guardedFetch(
      url,
      { ...ctx.config.fetch, trustedHosts: defineTrustedHosts(DRAMA_TRUSTED_HOSTS) },
      { headers },
    );
    return { status: res.status, body: res.body };
  };
}

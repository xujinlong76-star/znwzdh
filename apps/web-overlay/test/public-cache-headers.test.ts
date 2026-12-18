/**
 * 主 sitemap 的共享缓存头（2026-12-18 不升配、靠缓存降 TTFB）。
 *
 * 现网实测 /sitemap.xml 是 `public, max-age=0, must-revalidate` 恒
 * MISS、897KB —— 爬虫每次抓取都回源打 2 核小机全量生成。sitemap
 * 对所有请求者是同一份（origin 只来自配置、不读身份），可在
 * next.config headers() 给它声明共享缓存。
 *
 * TTL 口径与 src/app/sitemap.ts 的 cacheLife 同频（revalidate=300），
 * 不学 videos sitemap 的 s-maxage=3600：主 sitemap 文件头已写明
 * 健康巡检把 active 站标 broken 后类目页会 404，整份清单共享缓存
 * 1 小时等于持续向搜索引擎提交已 404 的 URL。SWR 给足 86400：
 * 过期后先供旧版、后台刷新，源站抖动时爬虫也不吃 5xx。
 *
 * 非空性：删掉 next.config 里 /sitemap.xml 那条规则，本文件立刻红。
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

type HeaderRule = {
  source: string;
  headers: Array<{ key: string; value: string }>;
};

async function loadRules(): Promise<HeaderRule[]> {
  const path = require.resolve("../next.config.js");
  delete require.cache[path];
  const config = require(path);
  return config.headers();
}

describe("主 sitemap 共享缓存头", () => {
  it("/sitemap.xml → public + s-maxage=300 + SWR=86400（与 cacheLife 300 同频）", async () => {
    const rules = await loadRules();
    const rule = rules.find((r) => r.source === "/sitemap.xml");
    expect(rule, "next.config headers() 缺 /sitemap.xml 规则").toBeTruthy();
    const cc = rule?.headers.find((h) => h.key === "Cache-Control");
    expect(cc?.value).toBe(
      "public, max-age=300, s-maxage=300, stale-while-revalidate=86400",
    );
  });
});

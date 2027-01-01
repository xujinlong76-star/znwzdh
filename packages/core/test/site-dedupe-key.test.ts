/**
 * 站点去重键（siteDedupeKey）：同一站点变体 URL 必须同键，不同站点必须异键。
 *
 * 背景（2026-12-02 全站去重）：实况库 6,040 站里 www/裸域、http/https、
 * 尾斜杠、语言路径等变体重复入库——既有 canonicalizeUrl 保留 scheme 与 www，
 * taxonomyCanonicalUrlKey 更刻意保留 www/scheme/query，两者都拦不住变体重复。
 * siteDedupeKey 是入库守卫与存量合并共用的归一化口径；本文件用实况清单里
 * 的真实重复对钉住它（R7：先在旧代码上红，再绿）。
 */
import { describe, expect, it } from "vitest";
import { siteDedupeKey } from "../src/types.ts";

describe("siteDedupeKey 同站变体同键", () => {
  const sameSitePairs: Array<[string, string, string]> = [
    // [说明, URL A, URL B] —— 均来自 2026-12-02 实况重复清单
    ["www 与裸域", "https://cloudflare.com", "https://www.cloudflare.com/"],
    ["www 与裸域（figma）", "https://figma.com", "https://www.figma.com/"],
    ["http 与 https", "http://www.people.com.cn", "https://www.people.com.cn/"],
    ["http 与 https + www", "http://www.12333.gov.cn", "https://www.12333.gov.cn/"],
    ["尾斜杠", "https://movie.douban.com", "https://movie.douban.com/"],
    ["默认端口", "https://example.com:443/path", "https://example.com/path"],
    ["http 默认端口", "http://example.com:80/path", "https://example.com/path"],
    ["默认文档 index.html", "https://example.com/index.html", "https://example.com/"],
    ["默认文档 index.php 子目录", "https://example.com/app/index.php", "https://example.com/app"],
    ["跟踪参数", "https://example.com/page?utm_source=x&fbclid=y", "https://example.com/page"],
    ["主机名大小写", "https://WWW.Example.COM/Path", "https://example.com/Path"],
    ["锚点不计", "https://example.com/page#section", "https://example.com/page"],
    ["无 scheme 补 https", "example.com/page", "https://example.com/page"],
    ["重复斜杠折叠", "https://example.com//a//b", "https://example.com/a/b"],
    ["参数排序", "https://example.com/p?b=2&a=1", "https://example.com/p?a=1&b=2"],
  ];
  it.each(sameSitePairs)("%s：同键", (_label, a, b) => {
    expect(siteDedupeKey(a)).not.toBe("");
    expect(siteDedupeKey(a)).toBe(siteDedupeKey(b));
  });
});

describe("siteDedupeKey 不同站点异键（不误杀）", () => {
  const distinctPairs: Array<[string, string, string]> = [
    ["子域产品不同站", "https://docs.example.com/", "https://example.com/"],
    ["github.io 不同租户", "https://alice.github.io/tool/", "https://bob.github.io/tool/"],
    ["同域不同产品路径", "https://example.com/pricing", "https://example.com/blog"],
    ["有效 query 不同", "https://example.com/p?mode=a", "https://example.com/p?mode=b"],
    ["非默认端口不同", "https://example.com:8443/", "https://example.com/"],
    ["https 交叉 80 端口非默认", "https://example.com:80/", "https://example.com/"],
    ["http 交叉 443 端口非默认", "http://example.com:443/", "https://example.com/"],
    ["https:80 与 http:443 互异", "https://example.com:80/", "http://example.com:443/"],
    ["路径大小写敏感", "https://example.com/CasePage", "https://example.com/casepage"],
    ["语言路径与根不同键（靠标题规则合并，不靠键）", "https://example.com/zh-cn", "https://example.com/"],
    ["www 之外的子域不剥", "https://m.example.com/", "https://example.com/"],
  ];
  it.each(distinctPairs)("%s：异键", (_label, a, b) => {
    expect(siteDedupeKey(a)).not.toBe(siteDedupeKey(b));
  });

  it("非 http(s) 与带凭证 URL 返回空键（不参与去重）", () => {
    expect(siteDedupeKey("javascript:alert(1)")).toBe("");
    expect(siteDedupeKey("ftp://example.com/file")).toBe("");
    expect(siteDedupeKey("https://user:pass@example.com/")).toBe("");
    expect(siteDedupeKey("")).toBe("");
    expect(siteDedupeKey("not a url at all :::")).toBe("");
  });
});

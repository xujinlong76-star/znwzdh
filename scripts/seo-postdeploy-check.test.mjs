import { describe, expect, it } from "vitest";
import {
  analyzeSitemap,
  evaluateApexRedirect,
  evaluateCanonical,
  evaluateHealth,
  evaluateIndexNowKeyRoute,
  evaluateOgUrl,
  extractHeadSignals,
  hasNoindex,
  normalizeOrigin,
  parseRobots,
  parseSitemapIndex,
  summarize,
} from "./lib/seo-postdeploy-check.mjs";

const ORIGIN = "https://www.58q8.com";

describe("seo-postdeploy-check 纯判定", () => {
  it("apex 单跳 301 保 path+query 才通过，302 与丢路径都失败", () => {
    expect(
      evaluateApexRedirect({ status: 301, location: `${ORIGIN}/?a=1`, requestPath: "/?a=1", expectedOrigin: ORIGIN }).ok,
    ).toBe(true);
    expect(
      evaluateApexRedirect({ status: 302, location: `${ORIGIN}/`, requestPath: "/", expectedOrigin: ORIGIN }).ok,
    ).toBe(false);
    expect(
      evaluateApexRedirect({ status: 301, location: `${ORIGIN}/`, requestPath: "/x?a=1", expectedOrigin: ORIGIN }).ok,
    ).toBe(false);
    expect(
      evaluateApexRedirect({ status: 301, location: "https://58q8.com/", requestPath: "/", expectedOrigin: ORIGIN }).ok,
    ).toBe(false);
  });

  it("canonical 必须恰好一条且同源", () => {
    expect(evaluateCanonical([`${ORIGIN}/`], ORIGIN).ok).toBe(true);
    expect(evaluateCanonical([], ORIGIN).ok).toBe(false);
    expect(evaluateCanonical([`${ORIGIN}/`, `${ORIGIN}/`], ORIGIN).ok).toBe(false);
    expect(evaluateCanonical(["https://58q8.com/"], ORIGIN).ok).toBe(false);
    expect(evaluateCanonical(["/relative"], ORIGIN).ok).toBe(false);
  });

  it("head 信号提取：验证 meta 只报有无，值不进结果", () => {
    const html = `<head>
      <link rel="canonical" href="${ORIGIN}/" />
      <meta property="og:url" content="${ORIGIN}/" />
      <meta name="google-site-verification" content="secret-value-123" />
      <meta name="robots" content="index, follow" />
      <script src="https://www.googletagmanager.com/gtag/js?id=G-XXXX"></script>
    </head>`;
    const signals = extractHeadSignals(html);
    expect(signals.canonicals).toEqual([`${ORIGIN}/`]);
    expect(signals.ogUrl).toBe(`${ORIGIN}/`);
    expect(signals.verification["google-site-verification"]).toBe(true);
    expect(signals.verification["baidu-site-verification"]).toBe(false);
    expect(signals.gaPresent).toBe(true);
    expect(JSON.stringify(signals)).not.toContain("secret-value-123");
  });

  it("实体单遍解码：&amp;quot; 不二次解成引号（CodeQL double-escaping）", () => {
    const signals = extractHeadSignals(`<link rel="canonical" href="${ORIGIN}/?a=1&amp;quot;x" />`);
    expect(signals.canonicals).toEqual([`${ORIGIN}/?a=1&quot;x`]);
    const amp = extractHeadSignals(`<link rel="canonical" href="${ORIGIN}/?a=1&amp;b=2" />`);
    expect(amp.canonicals).toEqual([`${ORIGIN}/?a=1&b=2`]);
  });

  it("og:url 缺失或异 host 判不通过（调用方按 warn 计）", () => {
    expect(evaluateOgUrl(`${ORIGIN}/`, ORIGIN).ok).toBe(true);
    expect(evaluateOgUrl(null, ORIGIN).ok).toBe(false);
    expect(evaluateOgUrl("https://58q8.com/", ORIGIN).ok).toBe(false);
  });

  it("noindex 判定认 meta 与 none 等价写法", () => {
    expect(hasNoindex("noindex, follow")).toBe(true);
    expect(hasNoindex("none")).toBe(true);
    expect(hasNoindex("index, follow")).toBe(false);
    expect(hasNoindex(null)).toBe(false);
  });

  it("robots 解析：双 sitemap 声明与 * 组全站封禁，具体 UA 组不误报", () => {
    const ok = parseRobots(
      `User-Agent: *\nAllow: /\nDisallow: /admin\n\nSitemap: ${ORIGIN}/sitemap.xml\nSitemap: ${ORIGIN}/videos/sitemap.xml\n`,
    );
    expect(ok.sitemaps).toHaveLength(2);
    expect(ok.disallowsAll).toBe(false);
    const blocked = parseRobots("User-Agent: *\nDisallow: /\n");
    expect(blocked.disallowsAll).toBe(true);
    const botOnly = parseRobots("User-Agent: SomeBot\nDisallow: /\n\nUser-Agent: *\nAllow: /\n");
    expect(botOnly.disallowsAll).toBe(false);
  });

  it("sitemap 分析：同 host 通过，异 host/重复/不可收录路径/空表都报问题", () => {
    const good = `<urlset><url><loc>${ORIGIN}/</loc></url><url><loc>${ORIGIN}/scenes</loc></url></urlset>`;
    expect(analyzeSitemap(good, ORIGIN)).toMatchObject({ count: 2, problems: [] });
    const bad = `<urlset>
      <url><loc>https://58q8.com/</loc></url>
      <url><loc>${ORIGIN}/search</loc></url>
      <url><loc>${ORIGIN}/scenes</loc></url>
      <url><loc>${ORIGIN}/scenes</loc></url>
    </urlset>`;
    const stats = analyzeSitemap(bad, ORIGIN);
    expect(stats.foreign).toBe(1);
    expect(stats.unindexable).toBe(1);
    expect(stats.duplicates).toBe(1);
    expect(stats.problems.length).toBe(3);
    expect(analyzeSitemap("<urlset></urlset>", ORIGIN).problems.length).toBe(1);
    // video sitemap 的 thumbnail_loc 外链不算异 host
    const video = `<urlset><url><loc>${ORIGIN}/videos/v/1</loc><video:video><video:thumbnail_loc>https://i.ytimg.com/x.jpg</video:thumbnail_loc></video:video></url></urlset>`;
    expect(analyzeSitemap(video, ORIGIN).problems).toEqual([]);
  });

  it("sitemap index：识别分片形态，空 index/异 host/重复子片判硬问题", () => {
    const index = `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <sitemap><loc>${ORIGIN}/videos/sitemap/1.xml</loc></sitemap>
      <sitemap><loc>${ORIGIN}/videos/sitemap/2.xml</loc></sitemap>
    </sitemapindex>`;
    const parsed = parseSitemapIndex(index, ORIGIN);
    expect(parsed.isIndex).toBe(true);
    expect(parsed.shards).toEqual([`${ORIGIN}/videos/sitemap/1.xml`, `${ORIGIN}/videos/sitemap/2.xml`]);
    expect(parsed.problems).toEqual([]);
    // urlset 不是 index，调用方走原 analyzeSitemap 路径
    expect(parseSitemapIndex(`<urlset><url><loc>${ORIGIN}/</loc></url></urlset>`, ORIGIN).isIndex).toBe(false);
    expect(parseSitemapIndex("<sitemapindex></sitemapindex>", ORIGIN).problems.length).toBe(1);
    const bad = `<sitemapindex>
      <sitemap><loc>https://58q8.com/videos/sitemap/1.xml</loc></sitemap>
      <sitemap><loc>${ORIGIN}/videos/sitemap/2.xml</loc></sitemap>
      <sitemap><loc>${ORIGIN}/videos/sitemap/2.xml</loc></sitemap>
    </sitemapindex>`;
    expect(parseSitemapIndex(bad, ORIGIN).problems.length).toBe(2);
  });

  it("IndexNow key 路由：404 未配置、200 合法、200 HTML fallback 判坏且不回显", () => {
    expect(evaluateIndexNowKeyRoute(404, "not configured").state).toBe("unconfigured");
    const key = "a".repeat(32);
    const ok = evaluateIndexNowKeyRoute(200, key);
    expect(ok.state).toBe("ok");
    expect(ok.detail).not.toContain(key);
    expect(evaluateIndexNowKeyRoute(200, "<!DOCTYPE html><html></html>").state).toBe("broken");
    expect(evaluateIndexNowKeyRoute(500, "").state).toBe("broken");
  });

  it("health build SHA：期望一致通过、不符失败、未给期望只报告", () => {
    const body = { ok: true, build: { sha: "9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba" } };
    expect(evaluateHealth(body, "9a295695").ok).toBe(true);
    expect(evaluateHealth(body, "b3c421dc").ok).toBe(false);
    expect(evaluateHealth(body, null).ok).toBe(true);
    expect(evaluateHealth({ ok: false }, null).ok).toBe(false);
    expect(evaluateHealth(null, "9a295695").ok).toBe(false);
  });

  it("汇总退出码：有 fail 才 1，warn 不挡部署", () => {
    expect(summarize([{ level: "pass" }, { level: "warn" }]).exitCode).toBe(0);
    expect(summarize([{ level: "pass" }, { level: "fail" }]).exitCode).toBe(1);
  });

  it("origin 归一化拒绝非 http(s) 与非法值", () => {
    expect(normalizeOrigin("https://www.58q8.com/path")).toBe(ORIGIN);
    expect(normalizeOrigin("ftp://x.example")).toBeNull();
    expect(normalizeOrigin("not a url")).toBeNull();
  });
});

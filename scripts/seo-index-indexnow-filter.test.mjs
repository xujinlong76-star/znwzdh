import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 守卫：POST /api/videos/seo-index 的 IndexNow 推送口径必须与收录决定一致。
 * - indexable=false 的视频详情页是 noindex（page.tsx robots 同口径），不得主动推 IndexNow；
 * - videos/sitemap.xml 本身不是落地页，不得塞进 urlList；
 * - 空 id 拼不出落地页，必须跳过；
 * - 无 videoConfig 条目 sitemap/RSS/audit 全线排除，推送段与 GET 样本都必须显式判存在，
 *   可选链 `videoConfig?.indexable !== false` 对无 config 条目为 true 会误推。
 * 同路由 GET 样本口径已含 indexable 过滤，本测试钉死 POST 推送段不回退。
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROUTE = join(ROOT, "apps/web-overlay/src/app/api/videos/seo-index/route.ts");

describe("seo-index IndexNow 推送过滤", () => {
  const src = readFileSync(ROUTE, "utf8");
  const start = src.indexOf("const urlList");
  const end = src.indexOf("submitUrlsToIndexNow", start);
  const segment = src.slice(start, end);

  it("推送段存在且只组装落地页 URL", () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(segment).toContain("/videos/v/");
    expect(segment).not.toContain("sitemap.xml");
  });

  it("过滤 indexable=false 与空 id", () => {
    expect(segment).toContain("indexable !== false");
    expect(segment).toContain("it.id?.trim()");
  });

  it("无 videoConfig 条目不推，GET 样本同口径", () => {
    expect(segment).toContain("it.videoConfig &&");
    expect(segment).not.toContain("videoConfig?.");
    const sampleStart = src.indexOf("sampleLandingUrls");
    const sample = src.slice(sampleStart, src.indexOf(".slice(0, 12)", sampleStart));
    expect(sample).toContain("it.videoConfig &&");
  });
});

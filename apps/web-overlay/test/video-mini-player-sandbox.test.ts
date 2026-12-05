import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { safeSrc } from "../src/lib/safe-url";
import { buildVideoEmbedUrlForSeo } from "../src/lib/video-embed-url";

/**
 * R91 [Low 待验证]：迷你播放器 iframe sandbox 含 allow-same-origin，
 * 且非 B 站/YouTube 平台的 sourceId 未经校验直通 src。
 *
 * 锁：else 分支走 safeSrc；sandbox 不含 allow-same-origin；不安全
 * sourceId 时不渲染 iframe；YouTube 分支与 buildVideoEmbedUrlForSeo
 * 的 vid 插值补 encodeURIComponent。
 *
 * 待验证子项（未在本机确证，见笔记）：data: 向量在 allow-same-origin
 * 下是否继承嵌入者源，须真实浏览器 PoC；本文件只锁代码行为。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
function overlaySrc(rel: string): string {
  return readFileSync(resolve(HERE, "..", rel), "utf8");
}

describe("R91 safeSrc：非白名单平台 sourceId 只放行 http(s)", () => {
  it("data: / javascript: / 协议相对一律拒掉", () => {
    expect(safeSrc("data:text/html,<script>alert(1)</script>")).toBeUndefined();
    expect(safeSrc("javascript:alert(1)")).toBeUndefined();
    expect(safeSrc("//evil.example/x")).toBeUndefined();
    expect(safeSrc("")).toBeUndefined();
    expect(safeSrc(undefined)).toBeUndefined();
  });

  it("http(s) 绝对 URL 原样放行", () => {
    expect(safeSrc("https://player.vimeo.com/video/123")).toBe(
      "https://player.vimeo.com/video/123",
    );
  });
});

describe("R91 video-mini-player.tsx 源码锁", () => {
  const src = overlaySrc("src/components/video-mini-player.tsx");

  it("sandbox 不含 allow-same-origin", () => {
    // 只查 sandbox 属性值本身，不查注释里的说明文字
    expect(src).not.toMatch(/sandbox="[^"]*allow-same-origin/);
    expect(src).toContain('sandbox="allow-scripts allow-popups allow-forms"');
  });

  it("else 分支走 safeSrc，不再原样直通 sourceId", () => {
    expect(src).toContain("safeSrc(sourceId)");
    expect(src).not.toMatch(/else\s*\{\s*\n\s*embedUrl = sourceId\n/);
  });

  it("不安全 sourceId 时不渲染 iframe（embedUrl 为空走占位）", () => {
    expect(src).toContain(") : embedUrl ? (");
    expect(src).toContain("该视频源暂不可用");
  });
});

describe("R91 video-player-page.tsx YouTube 分支编码", () => {
  it("sourceId 经 encodeURIComponent 再拼 embed 地址", () => {
    const src = overlaySrc("src/components/video-player-page.tsx");
    expect(src).toContain("https://www.youtube.com/embed/${encodeURIComponent(sourceId)}?autoplay=1");
  });
});

describe("R91 buildVideoEmbedUrlForSeo：vid 插值编码，& / ? 注不进查询串", () => {
  type Cfg = Parameters<typeof buildVideoEmbedUrlForSeo>[0];
  const cfg = (patch: Record<string, unknown>): Cfg =>
    patch as unknown as Cfg;

  it("YouTube vid 里的 & 被编码，不再多出 autoplay 参数", () => {
    const url = buildVideoEmbedUrlForSeo(cfg({ type: "youtube", videoId: "abc&autoplay=1" }));
    expect(url).toBe("https://www.youtube.com/embed/abc%26autoplay%3D1");
  });

  it("B 站 bvid / aid 里的 & 被编码", () => {
    expect(buildVideoEmbedUrlForSeo(cfg({ type: "bilibili", bvid: "BV1xx&x=1" }))).toContain(
      "bvid=BV1xx%26x%3D1",
    );
    expect(buildVideoEmbedUrlForSeo(cfg({ type: "bilibili", aid: "123&x=1" }))).toContain(
      "aid=123%26x%3D1",
    );
  });

  it("Vimeo / Dailymotion / TED vid 里的 ? 被编码", () => {
    expect(buildVideoEmbedUrlForSeo(cfg({ type: "vimeo", videoId: "12?x=1" }))).toBe(
      "https://player.vimeo.com/video/12%3Fx%3D1",
    );
    expect(buildVideoEmbedUrlForSeo(cfg({ type: "dailymotion", videoId: "ab?c" }))).toBe(
      "https://www.dailymotion.com/embed/video/ab%3Fc",
    );
    expect(buildVideoEmbedUrlForSeo(cfg({ type: "ted", videoId: "ab?c" }))).toBe(
      "https://embed.ted.com/talks/ab%3Fc",
    );
  });

  it("正常 vid 不受影响", () => {
    expect(buildVideoEmbedUrlForSeo(cfg({ type: "youtube", videoId: "dQw4w9WgXcQ" }))).toBe(
      "https://www.youtube.com/embed/dQw4w9WgXcQ",
    );
    expect(buildVideoEmbedUrlForSeo(cfg({ type: "bilibili", bvid: "BV1xx411c7mD" }))).toContain(
      "bvid=BV1xx411c7mD",
    );
  });
});

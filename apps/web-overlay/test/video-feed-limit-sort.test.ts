import { describe, expect, it } from "vitest";
import { generateVideoRssFeed, VIDEO_FEED_LIMIT } from "@/lib/video-seo";
import type { NavigationSubItem } from "@/types/navigation";

/**
 * 视频 feed 上限与排序守卫（2026-12-25，#844 SEO/性能）。
 *
 * 背景：公网直测 /videos/feed.xml 全量输出 2265 条/1.27MB 且未按
 * 发布时间排序，聚合器每轮轮询整份下载。RSS 语义是最新条目，
 * 全量发现走 videos sitemap 分片；与顶层 /feed.xml limit=50 同纪律。
 */

function videoItem(
  id: string,
  publishedAt?: string,
  extra: Partial<NavigationSubItem["videoConfig"]> = {},
): NavigationSubItem {
  return {
    id,
    title: `视频 ${id}`,
    description: `描述 ${id}`,
    href: `/videos/v/${id}`,
    enabled: true,
    videoConfig: {
      type: "bilibili",
      bvid: `BV${id}`,
      publishedAt,
      ...extra,
    },
  } as NavigationSubItem;
}

function feedIds(xml: string): string[] {
  return [...xml.matchAll(/<guid isPermaLink="false">([^<]+)<\/guid>/g)].map(
    (m) => m[1],
  );
}

describe("视频 feed 上限与排序", () => {
  it("超过上限时只输出最新 VIDEO_FEED_LIMIT 条", () => {
    const items = Array.from({ length: VIDEO_FEED_LIMIT + 50 }, (_, i) =>
      videoItem(
        `v${i}`,
        new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString(),
      ),
    );
    const ids = feedIds(generateVideoRssFeed(items, "https://example.com"));
    expect(ids).toHaveLength(VIDEO_FEED_LIMIT);
    // 最新一条在最前，最旧的 50 条被截断
    expect(ids[0]).toBe(`v${VIDEO_FEED_LIMIT + 49}`);
    expect(ids).not.toContain("v0");
    expect(ids).not.toContain("v49");
  });

  it("按 publishedAt 降序，缺失/非法日期垫底且保持原相对序", () => {
    const items = [
      videoItem("old", "2021-01-01T00:00:00.000Z"),
      videoItem("nodate1"),
      videoItem("new", "2026-01-01T00:00:00.000Z"),
      videoItem("baddate", "not-a-date"),
      videoItem("mid", "2024-01-01T00:00:00.000Z"),
    ];
    const ids = feedIds(generateVideoRssFeed(items, "https://example.com"));
    expect(ids).toEqual(["new", "mid", "old", "nodate1", "baddate"]);
  });

  it("不可索引条目不占上限名额", () => {
    const items = [
      videoItem("broken-newest", "2026-06-01T00:00:00.000Z", {
        healthStatus: "broken",
      }),
      videoItem("noindex", "2026-05-01T00:00:00.000Z", { indexable: false }),
      ...Array.from({ length: VIDEO_FEED_LIMIT }, (_, i) =>
        videoItem(
          `ok${i}`,
          new Date(Date.UTC(2025, 0, 1) + i * 86_400_000).toISOString(),
        ),
      ),
    ];
    const ids = feedIds(generateVideoRssFeed(items, "https://example.com"));
    expect(ids).toHaveLength(VIDEO_FEED_LIMIT);
    expect(ids).not.toContain("broken-newest");
    expect(ids).not.toContain("noindex");
    expect(ids).toContain("ok0");
  });
});

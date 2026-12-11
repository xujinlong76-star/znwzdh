/**
 * fullscan-1211 切片 B 的 L 残余守卫（L1/L6/L7/L8/L10/L11）。
 *
 * 每条断言对应一个真实旧错：
 *  - L1：video-seo 缺时长编 600s/PT10M、缺发布日编「现在」、默认
 *    缩略图指向不存在的 /assets/cover/default-video.jpg；
 *  - L6：BriefWatch 请求失败被渲染成「未登录」引导；
 *  - L7：视频卡无 videoConfig 时徽章默认标 Bilibili；
 *  - L8：播放器 generateMetadata 不用 ?id=，标题恒为通用文案；
 *  - L10：弹幕纯本地保存却未明示，用户以为发出去大家都看得到；
 *  - L11：AI 摘要 Gemini 浏览器端路径不可达（process.env 在浏览器
 *    恒 undefined）且 key 进 URL query，属死代码+暴露面。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  formatIso8601Duration,
  generateVideoObjectSchema,
  generateVideoRssFeed,
  generateVideoSitemapXml,
} from "../src/lib/video-seo";
import type { NavigationSubItem } from "../src/types/navigation";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const hit = candidates.find((p) => existsSync(join(p, "src", "lib", "video-seo.ts")));
  if (!hit) throw new Error("无法定位 web-overlay 根目录");
  return hit;
}

const ROOT = overlayRoot();
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

function videoItem(overrides: Partial<NavigationSubItem> = {}): NavigationSubItem {
  return {
    id: "v-l1",
    title: "L1 测试视频",
    description: "用于验证 SEO 默认值不再编造",
    href: "https://example.com/watch/v-l1",
    videoConfig: { type: "custom", url: "https://example.com/watch/v-l1" },
    ...overrides,
  } as NavigationSubItem;
}

describe("L1 video-seo 不编造默认值", () => {
  it("缺时长时 formatIso8601Duration 返回 undefined，不编 PT10M", () => {
    expect(formatIso8601Duration(undefined)).toBeUndefined();
    expect(formatIso8601Duration(0)).toBeUndefined();
    expect(formatIso8601Duration(90)).toBe("PT1M30S");
  });

  it("VideoObject 缺时长/发布日时省略字段，缩略图回退到存在的 og-default.png", () => {
    const schema = generateVideoObjectSchema(videoItem(), "https://example.com");
    expect(schema).not.toHaveProperty("duration");
    expect(schema).not.toHaveProperty("uploadDate");
    expect(schema.thumbnailUrl).toEqual(["https://example.com/og-default.png"]);
    expect(existsSync(join(ROOT, "public", "og-default.png"))).toBe(true);
  });

  it("VideoObject 有时长/发布日时如实输出", () => {
    const schema = generateVideoObjectSchema(
      videoItem({
        videoConfig: {
          type: "custom",
          url: "https://example.com/watch/v-l1",
          durationSec: 125,
          publishedAt: "2026-01-02T03:04:05.000Z",
        },
      } as Partial<NavigationSubItem>),
      "https://example.com",
    );
    expect(schema.duration).toBe("PT2M5S");
    expect(schema.uploadDate).toBe("2026-01-02T03:04:05.000Z");
  });

  it("视频 sitemap 缺时长/发布日时省略对应标签，不编 600s 与当前时间", () => {
    const xml = generateVideoSitemapXml([videoItem()], "https://example.com");
    expect(xml).toContain("<video:thumbnail_loc>https://example.com/og-default.png</video:thumbnail_loc>");
    expect(xml).not.toContain("<video:duration>");
    expect(xml).not.toContain("<video:publication_date>");
  });

  it("视频 RSS 缺发布日时省略 pubDate，不编当前时间", () => {
    const rss = generateVideoRssFeed([videoItem()], "https://example.com");
    expect(rss).not.toContain("<pubDate>");
  });
});

describe("L6 BriefWatch 失败与未登录分开", () => {
  const code = src("src/app/brief/brief-watch.tsx");

  it("请求失败有独立错误态与重试，不再落入未登录引导", () => {
    expect(code).toContain("setLoadError");
    expect(code).toContain("if (loadError)");
    expect(code).toContain("重试");
    expect(code).not.toContain("取不到简报（含未登录被拒）时岛保持安静");
  });
});

describe("L7 视频卡徽章不默认 Bilibili", () => {
  const code = src("src/components/video-card.tsx");

  it("无 videoConfig.type 时不渲染平台徽章", () => {
    expect(code).not.toContain("videoConfig?.type || 'bilibili'");
    expect(code).toContain("videoConfig?.type");
  });
});

describe("L8 播放器元信息按 ?id= 取标题", () => {
  const code = src("src/app/videos/player/page.tsx");

  it("generateMetadata 读取 searchParams 并定位视频", () => {
    expect(code).toContain("generateMetadata({");
    expect(code).toContain("locateInitial(navigationData, requestedId)");
    expect(code).toContain("initialVideo.title");
  });
});

describe("L10 弹幕明示仅本机可见", () => {
  it("播放器弹幕区写明弹幕只保存在本机浏览器", () => {
    const code = src("src/components/video-player-page.tsx");
    expect(code).toContain("弹幕仅保存在本机浏览器");
  });
});

describe("逐字稿空态不与平台字幕矛盾", () => {
  it("空态只断言本站无可搜逐字稿，并说明平台播放器可能自带字幕开关", () => {
    const code = src("src/components/video-player-side-panel.tsx");
    expect(code).toContain("本站没有这条视频的可搜逐字稿");
    expect(code).toContain("播放器内可能有平台自带的字幕开关");
    expect(code).not.toContain("这条视频没有自带字幕，也没有导入过字幕");
  });
});

describe("复扫同型残留（F5/F6/F7/F9/F10）", () => {
  it("F5 采集链默认封面不再指向不存在的资产", () => {
    const code = src("src/lib/video-subcategory-router.ts");
    expect(code).not.toContain("/assets/cover/default-video.jpg");
    expect(code).toContain("/og-default.png");
  });

  it("F6 平台误标三处收敛：无 type 不标 B 站、spotlight 用注册表、seo-index 计 unknown", () => {
    expect(src("src/app/videos/v/[id]/page.tsx")).not.toContain("|| 'bilibili'");
    const spotlight = src("src/components/search/spotlight-modal.tsx");
    expect(spotlight).not.toContain("platform === 'bilibili' ? 'B站' : 'YouTube'");
    expect(spotlight).toContain("VIDEO_PLATFORM_REGISTRY[platform]?.shortName");
    expect(src("src/app/api/videos/seo-index/route.ts")).not.toContain("|| 'bilibili'");
  });

  it("F7 SEO 不再编造内容描述与章节终点", () => {
    const code = src("src/lib/video-seo.ts");
    expect(code).not.toContain("涵盖核心原理剖析");
    expect(code).not.toContain("核心技术教程与实战演示");
    expect(code).not.toContain("startOffset + 180");
    expect(code).not.toContain("keywords.add('视频教程')");
  });

  it("F9 时长未知时估算文案明说假设时长", () => {
    const code = src("src/lib/video-ai-summary.ts");
    expect(code).toContain("按假设时长（约 10 分钟）均分");
    // 只锁摘要调用点：断点续播的内部时长兜底不冒充真实时长，不在本条范围
    expect(src("src/components/video-player-page.tsx")).toContain(
      "durationSec: selectedVideo.videoConfig.durationSec,",
    );
    expect(src("src/contexts/VideoPlayerContext.tsx")).toContain("durationSec: config.durationSec,");
  });

  it("F10 useWatchlist ready 初值恒 false（hook 层根治水合）", () => {
    const code = src("src/hooks/useWatchlist.ts");
    expect(code).toContain("const [ready, setReady] = useState(false)");
    expect(code).not.toContain("useState(() => watchlistInitialized && watchlistHydrated)");
  });
});

describe("第二轮复扫新发现（N1/N5/N6）", () => {
  it("N1 客户端组件不从 harvester 导入注册表（防 node 内建进浏览器包）", () => {
    const spotlight = src("src/components/search/spotlight-modal.tsx");
    expect(spotlight).toContain("from '@/lib/video-platform-registry'");
    expect(spotlight).not.toContain("video-multi-platform-harvester");
  });

  it("N5 管理侧无 type 不默认标 B 站", () => {
    expect(src("src/app/admin/videos/[id]/items/page.tsx")).not.toContain("|| 'bilibili'");
    expect(src("src/app/admin/videos/[id]/categories/[categoryId]/items/page.tsx")).not.toContain(
      "|| 'bilibili'",
    );
    expect(src("src/lib/video-harvester.ts")).not.toContain("type: record.oldItem.videoConfig?.type || 'bilibili'");
  });

  it("N6 摘要缓存换键失效旧文案、剪辑弹窗不编 600 时长", () => {
    expect(src("src/lib/video-ai-summary.ts")).toContain("devops_video_ai_summaries_v2");
    expect(src("src/components/video-player-page.tsx")).not.toContain(
      "durationSec={selectedVideo?.videoConfig?.durationSec || 600}",
    );
  });
});

describe("第三轮复扫新发现（R1-R4）", () => {
  it("R1 data-loader 不再把非 B站/YouTube 平台改写成 bilibili", () => {
    const code = src("src/lib/data-loader.ts");
    expect(code).not.toContain(": 'bilibili' // default fallback");
    // S6 后改用 Object.hasOwn（in 会被原型链键穿透），断言随新口径更新
    expect(code).toContain("Object.hasOwn(VIDEO_PLATFORM_REGISTRY, rawType)");
    expect(src("src/components/video-player-page.tsx")).not.toContain(
      "type === 'bilibili' ? 'Bilibili' : 'YouTube'",
    );
  });

  it("R2/R3 管理表单与采集徽章无 type 不默认 B 站", () => {
    expect(src("src/app/admin/videos/components/AddVideoItemForm.tsx")).not.toContain("|| 'bilibili'");
    expect(src("src/app/admin/videos/components/HarvestModal.tsx")).not.toContain(
      "REGISTRY.bilibili",
    );
    expect(src("src/components/video-auto-harvest-dialog.tsx")).not.toContain("REGISTRY.bilibili");
  });

  it("R4 播放进度与采集报告不编造时长/热度/作者", () => {
    expect(src("src/components/video-player-page.tsx")).not.toContain("durationSec || 600");
    expect(src("src/contexts/VideoPlayerContext.tsx")).not.toContain("durationSec || 600");
    const dialog = src("src/components/video-auto-harvest-dialog.tsx");
    expect(dialog).not.toContain("'开发者讲师'");
    expect(dialog).not.toContain("|| 85");
    expect(dialog).not.toContain("durationSec || 600");
  });
});

describe("第四轮同型猎扫（时长编造残留）", () => {
  it("播放/采集链不再编造 600/1200 时长", () => {
    expect(src("src/components/video-mini-player.tsx")).not.toContain("durationSec || 600");
    expect(src("src/hooks/useVideoPlayerState.ts")).not.toContain("durationSec || 600");
    expect(src("src/lib/video-autonomous-ai-harvester.ts")).not.toContain("durationSec || 600");
    expect(src("src/lib/video-multi-source-connector.ts")).not.toContain("|| 1200");
    expect(src("src/lib/video-multi-source-connector.ts")).not.toContain("Webhook 创作者");
  });
});

describe("第四轮复扫新发现（S1-S8）", () => {
  it("S1 云端 payload 时长未知不编造成已看完", () => {
    const code = src("src/lib/handoff-sync.ts");
    expect(code).not.toContain("Math.max(1, Math.floor(input.durationSec))");
    expect(code).toContain("input.durationSec > 0");
  });

  it("S2/S3 custom 与迷你播放器嵌入走 safeSrc/统一嵌入函数", () => {
    expect(src("src/components/video-player-page.tsx")).toContain("safeSrc(sourceId || selectedVideo.href)");
    const mini = src("src/components/video-mini-player.tsx");
    expect(mini).toContain("buildVideoEmbedUrlForSeo");
    expect(mini).not.toContain("embedUrl = sourceId");
  });

  it("S4/S8 评分与作者兜底不编造", () => {
    expect(src("src/app/admin/videos/components/HarvestModal.tsx")).not.toContain("freshnessScore || 80");
    expect(src("src/lib/video-playback-storage.ts")).not.toContain("未知讲师");
    expect(src("src/hooks/useVideoPlayerState.ts")).not.toContain("NavHub 开发者");
  });

  it("S6 平台校验用 hasOwn 防原型链穿透", () => {
    expect(src("src/lib/data-loader.ts")).toContain("Object.hasOwn(VIDEO_PLATFORM_REGISTRY, rawType)");
  });
});

describe("第五轮复扫新发现（N1-N9）", () => {
  it("N1/N2 合入侧放行 0 时长、接力卡不编造 0%", () => {
    expect(src("src/lib/handoff-sync.ts")).toContain("p.durationSec >= 0");
    expect(src("src/lib/handoff.ts")).toContain("item.durationSec > 0");
  });

  it("N3 迷你播放器 YouTube autoplay 随 isPlaying", () => {
    expect(src("src/components/video-mini-player.tsx")).toContain("autoplay=${isPlaying ? '1' : '0'}");
  });

  it("N4/N5 作者编造清零（数据层与展示层）", () => {
    const harvester = src("src/lib/video-multi-platform-harvester.ts");
    expect(harvester).not.toContain("创作者`");
    expect(harvester).not.toContain("YouTube Creator");
    expect(harvester).not.toContain("Creator'");
    expect(harvester).not.toContain("TED Speaker");
    expect(src("src/app/videos/v/[id]/page.tsx")).not.toContain("vc.author || platformMeta.shortName");
    expect(src("src/components/site-detail-view.tsx")).not.toContain("'技术精选'");
  });

  it("N6/N7/N9 评分兜底与原型穿透与课件时长", () => {
    expect(src("src/app/admin/videos/components/VideoSeoGovernancePanel.tsx")).not.toContain("?? 85");
    expect(src("src/lib/modular/card-display-modes.ts")).toContain("Object.hasOwn(VIEW_MODE_REGISTRY, mode)");
    expect(src("src/lib/video-slide-detector.ts")).not.toContain("ch.duration || 300");
  });
});

describe("第六轮复扫新发现（M1-M5）", () => {
  it("M1 离线续播行未知时长不显 0%", () => {
    const code = src("src/components/offline-snapshot-sections.tsx");
    expect(code).toContain("row.durationSec > 0");
    expect(code).not.toContain("续播 · 已看 {row.progressPercent}%");
  });

  it("M2 分享海报无作者不印编造作者名", () => {
    expect(src("src/components/video-share-poster-dialog.tsx")).not.toContain("技术专家");
    expect(src("src/app/api/og/video/route.ts")).not.toContain("技术专家");
  });

  it("M3 WIDGET_REGISTRY 谓词统一 hasOwn", () => {
    expect(src("src/lib/modular/registry.ts")).toContain("export function isKnownWidgetType");
    expect(src("src/lib/modular/use-modular-layout.ts")).not.toContain("Boolean(WIDGET_REGISTRY[type])");
    expect(src("src/lib/modular/install-preset-direct.ts")).not.toContain("Boolean(WIDGET_REGISTRY[type])");
    expect(src("src/components/plugins/plugin-install-modal.tsx")).not.toContain("Boolean(WIDGET_REGISTRY[type])");
    expect(src("src/components/modular/modular-item.tsx")).toContain("Object.hasOwn(WIDGET_COMPONENTS, widget.type)");
  });

  it("M4 空集均分不编造满分", () => {
    expect(src("src/app/admin/videos/page.tsx")).not.toContain("averageFreshness ?? 100");
    expect(src("src/app/api/videos/harvest/route.ts")).not.toContain(": 100");
    expect(src("src/lib/webhook-notifier.ts")).not.toContain(": 100");
  });
});

describe("第七轮复扫新发现（N1-N9）", () => {
  it("N2/N3/N4/N5 布局包穿透、峰值编造、留存满分、搜索兜底 75", () => {
    expect(src("src/lib/modular/declarative-layout-pack.ts")).toContain("Object.hasOwn(inlineCustomSites, sid)");
    expect(src("src/app/admin/stats/page.tsx")).toContain("peakLat === null ? '—'");
    expect(src("src/app/admin/plugins/page.tsx")).not.toContain(": 100}%");
    expect(src("src/lib/video-search-index.ts")).not.toContain("?? 75");
  });

  it("N7/N8 OG 页脚品牌与审计评分呈现诚实化", () => {
    const og = src("src/app/api/og/video/route.ts");
    expect(og).not.toContain("devops.hub");
    expect(og).not.toContain("DevOps Platform");
    expect(src("src/components/plugins/plugin-url-health-panel.tsx")).toContain("启发式估算");
  });

  it("N9 null 契约类型同步", () => {
    expect(src("src/app/admin/videos/page.tsx")).toContain("averageFreshness: number | null");
    expect(src("src/app/admin/videos/components/VideoSeoGovernancePanel.tsx")).toContain("seoScore: number | null");
  });
});

describe("第八轮复扫新发现（R1-R5）", () => {
  it("R1 布局包幻影条目守卫、R2 审计弹窗启发式明示、R4 推荐先验中性", () => {
    const pack = src("src/lib/modular/declarative-layout-pack.ts");
    expect(pack).toContain("Object.hasOwn(pack.inlineCustomSites, sid)");
    expect(pack).toContain("typeof fromInline.title === 'string'");
    expect(src("src/components/ai/site-health-audit-modal.tsx")).toContain("启发式估算可信度");
    expect(src("src/lib/video-recommendation.ts")).toContain("qualityScore ?? 50");
  });

  it("R3 空集满分清零（覆盖率/健康度 null 契约）", () => {
    expect(src("src/app/admin/data/link-health/page.tsx")).toContain("coveragePct: number | null");
    expect(src("src/lib/navhub-api/health.ts")).toContain("healthScore: number | null");
  });

  it("R5 平台注册表查找走 hasOwn 助手", () => {
    expect(src("src/lib/video-platform-registry.ts")).toContain("export function lookupVideoPlatform");
    for (const f of [
      "src/components/video-card.tsx",
      "src/components/video-player-page.tsx",
      "src/app/videos/v/[id]/page.tsx",
    ]) {
      expect(src(f)).not.toContain("|| VIDEO_PLATFORM_REGISTRY.custom");
    }
  });
});

describe("第十轮复扫新发现（N1-N5）", () => {
  it("N1/N3 LOGO_TILE_MAP 与 marketplace STATUS_META hasOwn", () => {
    expect(src("src/components/site-favicon.tsx")).toContain("Object.hasOwn(LOGO_TILE_MAP, hostname)");
    expect(src("src/app/marketplace/mine/page.tsx")).toContain("Object.hasOwn(STATUS_META, plugin.status)");
  });

  it("N2 空库新鲜度不误报极佳、N4 渲染层纯函数抽取", () => {
    expect(src("src/app/admin/videos/components/VideoTelemetryDashboard.tsx")).toContain("暂无视频可评估新鲜度");
    expect(src("src/lib/modular/workspace-layout-v2.ts")).toContain("export function expandInlineSiteIds");
    expect(src("src/components/navigation-category-section.tsx")).toContain("expandInlineSiteIds(");
  });

  it("N5 枚举键 hasOwn 与可观测性空集 null", () => {
    expect(src("src/app/admin/jobs/page.tsx")).toContain("Object.hasOwn(STATUS_MAP, j.status)");
    expect(src("src/components/ai/site-health-audit-modal.tsx")).toContain("Object.hasOwn(aiAlternatives, issue.siteId)");
    expect(src("src/lib/navhub-api/admin-ai.ts")).toContain("successRate: number | null");
  });
});

describe("第十一轮复扫新发现（F1-F10）", () => {
  it("F1/F3/F4 Record 读取走 hasOwn/ownGet", () => {
    const modal = src("src/components/ai/site-health-audit-modal.tsx");
    expect(modal).toContain("Object.hasOwn(altProbes, issue.siteId)");
    expect(modal).toContain("Object.hasOwn(altNotices, issue.siteId)");
    expect(src("src/components/plugins/plugin-url-health-panel.tsx")).toContain("function ownGet");
    expect(src("src/components/compare-view.tsx")).toContain("function ownGet");
  });

  it("F2 探活档位结构化透传、F5 空小时 null、F6 activeModel null", () => {
    expect(src("src/lib/navhub-api/health.ts")).toContain("probeReason?: string");
    expect(src("src/components/ai/site-health-audit-modal.tsx")).toContain("gradeReason: s.probeReason");
    expect(src("src/lib/navhub-api/admin-ai.ts")).toContain("latencyMs: number | null");
  });

  it("F7 枚举键簇 hasOwn 逐处钉死", () => {
    expect(src("src/app/admin/audit/page.tsx")).toContain("Object.hasOwn(KIND_LABELS, it.actorKind)");
    expect(src("src/app/admin/collections/page.tsx")).toContain("Object.hasOwn(KIND_LABELS, c.kind)");
    expect(src("src/app/me/workspaces/page.tsx")).toContain("Object.hasOwn(ROLE_META, role)");
    expect(src("src/components/site-detail-view.tsx")).toContain("Object.hasOwn(FACET_LABELS, fKey)");
    expect(src("src/app/search/search-results.tsx")).toContain("Object.hasOwn(CHANNEL_LABELS, channel)");
    expect(src("src/components/home-plugin-spotlight.tsx")).toContain("Object.hasOwn(MARKETPLACE_KIND_LABELS, plugin.kind)");
    expect(src("src/components/plugins/plugin-url-health-panel.tsx")).toContain("Object.hasOwn(CANDIDATE_GRADE_META, rep.grade)");
    expect(src("src/lib/site-decision.ts")).toContain("Object.hasOwn(PRICING_LABELS, value)");
    expect(src("src/components/home-diy-outline-dialog.tsx")).toContain("Object.hasOwn(categoryTitleMap, id)");
  });

  it("F8 管理台空集口径与 FTS 能力接线、F9 兜底原样状态串", () => {
    const dash = src("src/app/admin/AdminDashboardClient.tsx");
    expect(dash).toContain("data.capabilities.fts ? 'FTS5 (CJK)' : '未启用'");
    expect(dash).not.toContain("runtime ? runtime.p95LatencyMs : 0");
    expect(src("src/app/admin/data/page.tsx")).toContain("label: status,");
    expect(src("src/app/marketplace/mine/page.tsx")).toContain("label: plugin.status,");
  });

  it("F10 分支顺序与 hasOwn 本体守卫（删 hasOwn 留字符串校验仍须红）", () => {
    const telemetry = src("src/app/admin/videos/components/VideoTelemetryDashboard.tsx");
    expect(telemetry.indexOf("total === 0")).toBeLessThan(telemetry.indexOf("urgentList.length === 0"));
    expect(src("src/lib/modular/workspace-layout-v2.ts")).toContain("Object.hasOwn(inlineMap, sid)");
    expect(src("src/components/admin/notification-delivery-panel.tsx")).toContain("Object.hasOwn(DELIVERY_META, d.status)");
    expect(src("src/components/ai/site-health-audit-modal.tsx")).toContain("Object.hasOwn(GRADE_META, alt.grade)");
  });
});

describe("第十二轮复扫新发现（N1-N10）", () => {
  it("N1/N4/N7 Record 裸索引否定守卫（裸读再现即红）", () => {
    const panel = src("src/components/plugins/plugin-url-health-panel.tsx");
    expect(panel).not.toMatch(/\b(results|history|aiHealResults|aiLoadingPacks|fixingPacks|fixSuccessPacks|packTabs|deepResults|trendResults)\[/);
    expect(panel).toContain("ownGet(deepResults, pack.slug)");
    const compare = src("src/components/compare-view.tsx");
    expect(compare).not.toMatch(/\b(verifyingIds|savingPriceIds|scrapingPriceIds|priceCandidates|priceMessages|verifyMessages)\[/);
    expect(src("src/lib/compare.ts")).toContain("Object.hasOwn(input.siteTitles, input.siteId)");
  });

  it("N2/N3/N4/N9 逐时 null、donut FTS、均值标注与未知态", () => {
    expect(src("src/components/admin/dashboard/dashboard-traffic-chart.tsx")).toContain("p95Ms: number | null");
    expect(src("src/components/admin/dashboard/dashboard-traffic-chart.tsx")).toContain("均值: ${avgLatencyMs");
    expect(src("src/components/admin/dashboard/dashboard-status-donut.tsx")).toContain("capabilities ? (capabilities.fts ? 'FTS5 (CJK)' : '未启用') : '--'");
    expect(src("src/app/admin/AdminDashboardClient.tsx")).toContain("runtime ? runtime.totalRequests : '--'");
  });

  it("N5/N8 枚举键逐处与 N10 HTTP 状态不编造", () => {
    expect(src("src/components/home-diy-outline-dialog.tsx")).toContain("Object.hasOwn(categoryTitleMap, slug.trim())");
    expect(src("src/app/search/search-results.tsx")).toContain("Object.hasOwn(PLUGIN_KIND_LABELS, plugin.kind)");
    expect(src("src/app/admin/data/restore/page.impl.tsx")).toContain("Object.hasOwn(REASON_TEXT, reason)");
    expect(src("src/app/admin/site/page.impl.tsx")).toContain("Object.hasOwn(HOME_SECTION_LABELS, key)");
    expect(src("src/components/plugins/plugin-url-health-panel.tsx")).toContain("HTTP {item.status ?? '—'}");
    expect(src("src/components/plugins/plugin-url-health-panel.tsx")).not.toContain("item.status ?? 200");
  });

  it("N6 activeModel 与生产方守卫", () => {
    expect(src("src/lib/navhub-api/admin-ai.ts")).toContain("activeModel: string | null");
  });
});

describe("/drama 追剧角标不触发水合不一致", () => {
  it("ready 派生文案等本地 mounted 后才渲染（懒加载挂载时 hook 全局已 hydrated）", () => {
    const code = src("src/components/drama-content.tsx");
    expect(code).toContain("const [mounted, setMounted] = useState(false)");
    expect(code).toContain("const showWatch = mounted && ready && !storageBlocked");
    expect(code).toContain("{showWatch");
  });
});

describe("L11 AI 摘要删除 Gemini 浏览器死路径", () => {
  it("video-ai-summary 不再直连 Gemini、不再读浏览器端 key", () => {
    const code = src("src/lib/video-ai-summary.ts");
    expect(code).not.toContain("generativelanguage.googleapis.com");
    expect(code).not.toContain("GEMINI_API_KEY");
    expect(code).not.toContain("ai-gemini");
  });

  it("侧栏不再宣称 AI 核心摘要（启发式如实标注）", () => {
    const code = src("src/components/video-player-side-panel.tsx");
    expect(code).not.toContain("AI 核心摘要");
    expect(code).toContain("本地启发式摘要");
  });
});

describe('fullscan 第 13 轮 M1–M6 残留清零', () => {
  it('M1: categoryTitleMap/siteTitles/catTitles 外部键读取 hasOwn 化', () => {
    const nav = src('src/components/navigation-content.tsx')
    expect(nav).not.toMatch(/categoryTitleMap\[[^\]]+\] \|\|/)
    expect(nav).toContain('Object.hasOwn(categoryTitleMap,')
    const prefs = src('src/app/preferences/page.tsx')
    expect(prefs).toContain('Object.hasOwn(siteTitles, id)')
    expect(prefs).toContain('Object.hasOwn(catTitles, c)')
    const settings = src('src/components/user-center/settings-panel.tsx')
    expect(settings).not.toMatch(/boundId in remoteTitles/)
    expect(settings).toContain('Object.hasOwn(remoteTitles, boundId)')
    const batch = src('src/lib/batch-operations.ts')
    expect(batch).toContain('Array.isArray(pinnedMap[categoryId])')
    const panel = src('src/components/plugins/plugin-url-health-panel.tsx')
    expect(panel).toContain('Object.hasOwn(REASON_LABELS,')
    expect(panel).toContain('Object.hasOwn(DEEP_VERDICT_LABELS,')
    expect(panel).not.toMatch(/REASON_LABELS\[item\.failureKind\] \?\?/)
    // setter prev 裸读变体守卫（M4 正则缺口）：prev 读取必须经 hasOwn
    expect(panel).toContain('Object.hasOwn(prev, slug)')
    expect(panel).not.toMatch(/(?<!hasOwn\(prev, slug\) \? )prev\[slug\]\?\./)
  })

  it('M2: 管理大盘未知态不编造 0/确定态', () => {
    const dash = src('src/app/admin/AdminDashboardClient.tsx')
    expect(dash).not.toMatch(/metrics24h\?\.healthChecks \?\? 0/)
    expect(dash).not.toMatch(/metrics24h\?\.jobsPending \?\? 0/)
    expect(dash).not.toMatch(/metrics24h\?\.authFailures \?\? 0/)
    expect(dash).not.toMatch(/linucb\?\.feedbackCount \?\? 0/)
    expect(dash).toContain("data ? (data.capabilities.semantic ? 'sqlite-vec' : '降级') : '--'")
    const donut = src('src/components/admin/dashboard/dashboard-status-donut.tsx')
    expect(donut).toContain('const loaded = statusCodes !== undefined')
    expect(donut).toContain("capabilities ? (capabilities.fts ? 'FTS5 (CJK)' : '未启用') : '--'")
    expect(donut).toContain("capabilities ? (capabilities.llm ? '网关就绪' : '备用池接入') : '--'")
  })

  it('M3: 慢路由空态不编造 P95 结论', () => {
    const slow = src('src/components/admin/dashboard/dashboard-slow-routes.tsx')
    expect(slow).not.toContain('P95 &lt; 50ms')
    expect(slow).toContain('暂无平均耗时 ≥5ms 的路由')
  })

  it('M4/M5: 流量图 null 消费与当前小时 QPS 折算有守卫', () => {
    const chart = src('src/components/admin/dashboard/dashboard-traffic-chart.tsx')
    expect(chart).not.toMatch(/>\{activePoint\.p95Ms\} ms</)
    expect(chart).toContain("activePoint.p95Ms != null ? `${activePoint.p95Ms} ms` : '—'")
    expect(chart).toContain('当前未完小时按已流逝秒数折算')
    expect(chart).not.toContain('(activePoint.requests / 3600).toFixed(2)')
  })
})

describe('fullscan 第 14 轮 N1–N9 残留清零', () => {
  it('N1/N2: pinned 簇 Array.isArray 守卫（core 事实源与 overlay 一致）', () => {
    const core = readFileSync(join(ROOT, '..', '..', 'packages', 'core', 'src', 'batch-operations.ts'), 'utf8')
    expect(core).toContain('Array.isArray(pinnedMap[categoryId])')
    const section = src('src/components/navigation-category-section.tsx')
    expect(section).toContain('Array.isArray(pinnedSiteIdsByCategory[category.id])')
    expect(section).not.toMatch(/pinnedSiteIdsByCategory\[[^\]]+\] \|\| \[\]/)
    const presets = src('src/lib/modular/diy-presets.ts')
    expect(presets).toContain('Array.isArray(currentPinnedMap[categoryId])')
    const combine = src('src/lib/modular/category-combine.ts')
    expect(combine).toContain('Array.isArray(movedMap[targetId])')
    const crdt = src('src/lib/crdt-sync.ts')
    expect(crdt).toContain('Array.isArray(rawPinned)')
  })

  it('N3: layout-pack categoryTitleMap?.[ 变体已 hasOwn 化', () => {
    const dlg = src('src/components/diy/layout-pack-studio-dialog.tsx')
    expect(dlg).not.toMatch(/categoryTitleMap\?\.\[/)
    expect(dlg).toContain('Object.hasOwn(categoryTitleMap, b.id)')
  })

  it('N4/N5/N8/N9: 未知态与常数展示清零', () => {
    const dash = src('src/app/admin/AdminDashboardClient.tsx')
    expect(dash).not.toMatch(/security\?\.tokenStats\.active \?\? 0/)
    expect(dash).not.toMatch(/linucb\?\.alpha \?\? 0\.15/)
    expect(dash).toContain("linucb ? linucb.alpha : '--'")
    const slow = src('src/components/admin/dashboard/dashboard-slow-routes.tsx')
    expect(slow).toContain('routes === undefined')
    expect(slow).toContain('慢路由数据加载中…')
    const donut = src('src/components/admin/dashboard/dashboard-status-donut.tsx')
    expect(donut).not.toContain('sqlite-vec (512)')
    const videos = src('src/app/admin/videos/page.tsx')
    expect(videos).not.toMatch(/overview\?\.totalVideos \?\? 0/)
    expect(videos).not.toMatch(/overview\?\.outdatedCount \?\? 0/)
  })

  it('N6: 裸索引多变体否定守卫（?? / ?.[ / 无兜底 / in 判定）', () => {
    const nav = src('src/components/navigation-content.tsx')
    expect(nav).not.toMatch(/categoryTitleMap\[[^\]]+\] \?\?/)
    expect(nav).not.toMatch(/categoryTitleMap\?\.\[/)
    const panel = src('src/components/plugins/plugin-url-health-panel.tsx')
    expect(panel).not.toMatch(/slug in prev/)
    expect(panel).not.toMatch(/REASON_LABELS\[[^\]]+\] \|\|/)
    const market = src('src/components/plugin-market-board.tsx')
    expect(market).toContain('Object.hasOwn(KIND_LABELS, kind)')
    expect(market).not.toMatch(/KIND_LABELS\[kind\] \?\?/)
    const feed = src('src/lib/modular/feed-parse.ts')
    expect(feed).toContain('Object.hasOwn(NAMED_ENTITIES,')
    const fav = src('src/lib/favorites-live-resolve.ts')
    expect(fav).toContain('Object.hasOwn(MOVED_SITE_ID_ALIASES, siteId)')
    const summary = src('src/components/video-ai-summary.tsx')
    expect(summary).toContain('Object.hasOwn(SOURCE_LABELS, s)')
    const detail = src('src/components/site-detail-view.tsx')
    expect(detail).toContain('Object.hasOwn(RELATION_TYPE_LABEL, eco.relationType)')
    expect(detail).toContain('Object.hasOwn(SITE_REPORT_KIND_LABELS, kind)')
    const manifest = src('src/lib/plugins/plugin-manifest.ts')
    expect(manifest).not.toMatch(/key in baseTokens|key in targetTokens/)
    const adminPlugins = src('src/app/admin/plugins/page.tsx')
    expect(adminPlugins).not.toMatch(/alert\.kind in counts|key in rowBusy/)
  })
})

describe('fullscan 第 15 轮 F1–F15 残留清零', () => {
  it('F1/F2: 标签与搜索别名映射 hasOwn 化（原型名不再崩溃/垃圾纠正）', () => {
    const tag = src('src/lib/tag-hygiene.ts')
    expect(tag).toContain('Object.hasOwn(SPECIAL_TAG_MAPPING, raw)')
    expect(tag).toContain('Object.hasOwn(TAG_SYNONYM_MAP, key)')
    expect(tag).not.toMatch(/(?<!hasOwn\(SPECIAL_TAG_MAPPING, raw\)\) \{\s*return )SPECIAL_TAG_MAPPING\[raw\]/)
    const tax = src('src/lib/seo/tag-taxonomy.ts')
    expect(tax).toContain('Object.hasOwn(SPECIAL_ALIASES, key)')
    const aliases = readFileSync(join(ROOT, '..', '..', 'packages', 'core', 'src', 'site-aliases.ts'), 'utf8')
    expect(aliases).toContain('Object.hasOwn(SITE_ALIASES, norm)')
    expect(aliases).not.toMatch(/SITE_ALIASES\[norm\] \?\?/)
  })

  it('F3: 声明式状态徽章按真实 status 渲染', () => {
    const w = src('src/components/modular/modules/declarative-widget.tsx')
    expect(w).toContain('effectiveStatus')
    expect(w).toContain("'系统降级运行'")
    expect(w).toContain("'状态未知'")
    expect(w).not.toContain('所有核心中枢与数据流完全就绪')
  })

  it('F4–F8/F11–F14: 双生与同簇补齐', () => {
    const manifest = readFileSync(join(ROOT, '..', '..', 'packages', 'core', 'src', 'plugin-manifest.ts'), 'utf8')
    expect(manifest).not.toMatch(/key in baseTokens|key in targetTokens/)
    const presets = src('src/lib/modular/diy-presets.ts')
    expect(presets).not.toMatch(/mergedPinnedSitesMap\[catId\] \|\| \[\]/)
    const diy = src('src/lib/modular/use-home-diy.ts')
    expect(diy).toContain('storedOrder(sourceContainerId)')
    expect(diy).not.toMatch(/prevOrderMap\[sourceContainerId\] \?\? \[\]/)
    const combine = src('src/lib/modular/category-combine.ts')
    expect(combine).toContain('Object.hasOwn(siteCategoryOverrides, item.id)')
    const subs = readFileSync(join(ROOT, '..', '..', 'apps', 'api', 'src', 'routes', 'submissions.ts'), 'utf8')
    expect(subs).toContain('Object.hasOwn(statusMap, requested)')
    const mask = src('src/lib/modular/feature-mask-store.ts')
    expect(mask).not.toMatch(/key in cardElements|rawStripped in cardElements/)
    expect(mask).not.toMatch(/categoryTitleMap\?\.\[rawId\]/)
    const resize = src('src/lib/modular/module-resize-store.ts')
    expect(resize).not.toMatch(/moduleId in sharedSizes/)
    const eco = readFileSync(join(ROOT, '..', '..', 'packages', 'core', 'src', 'ecosystem.ts'), 'utf8')
    expect(eco).toContain('Object.hasOwn(ECOSYSTEM_HOST_ALIASES, bareHost)')
  })

  it('F9/F10: 未知态与种子样本清零', () => {
    const crawl = src('src/app/admin/crawl-ops/page.tsx')
    expect(crawl).toContain("loading?'正在读取运营数据…':'运营数据暂不可用，请稍后重试'")
    const qoe = src('src/lib/video-qoe-telemetry.ts')
    expect(qoe).not.toContain('bandwidthSamples: number[] = [12.5]')
    expect(qoe).not.toContain('let ttfb = 180')
    expect(qoe).toContain('ttfbMs: number | null')
    const sentinel = src('src/components/video-network-sentinel.tsx')
    expect(sentinel).toContain("metrics.sampled ? currentStyle.text : '暂无样本'")
  })

  it('F15: 守卫多变体（无兜底裸读/prev 裸读/其他键名 in）', () => {
    const nav = src('src/components/navigation-content.tsx')
    expect(nav).not.toMatch(/const label = categoryTitleMap\[blockId\]/)
    expect(nav).not.toMatch(/categoryTitleMap\[sel\.blockId\] \|\|/)
    const panel = src('src/components/plugins/plugin-url-health-panel.tsx')
    expect(panel).not.toMatch(/(?<!hasOwn\(prev, slug\) \? )prev\[slug\]\?\./)
    const adminPlugins = src('src/app/admin/plugins/page.tsx')
    expect(adminPlugins).not.toMatch(/review\.id in prev/)
    expect(adminPlugins).toContain('Object.hasOwn(prev, review.id)')
    const grid = src('src/lib/modular/use-home-diy-grid.ts')
    expect(grid).toContain('Array.isArray(prev.pinnedSiteIdsByCategory[categoryId])')
    const videos = src('src/app/admin/videos/page.tsx')
    expect(videos).not.toMatch(/overview\?\.historyCount \?\? 0/)
    const dash = src('src/app/admin/AdminDashboardClient.tsx')
    expect(dash).not.toMatch(/security\?\.tokenStats\.expired \?\? 0/)
  })
})

describe('fullscan 第 16 轮 G1–G5 残留清零', () => {
  it('G1/G5: navigation-category-section 读者侧裸读模式级守卫', () => {
    const s = src('src/components/navigation-category-section.tsx')
    expect(s).not.toMatch(/Boolean\(expandedGroups\[/)
    expect(s).not.toMatch(/revealCounts\[[^\]]+\] \?\?/)
    expect(s).not.toMatch(/next\[key\] \?\?/)
    expect(s).toContain('Object.hasOwn(expandedGroups, entry.subCategory.id)')
    expect(s).toContain("typeof revealCounts[key] === 'number'")
    expect(s).not.toMatch(/categoryDensityOverrides\?\.\[/)
    expect(s).not.toMatch(/= siteOrderByCategory\?\.\[/)
    expect(s).toContain('Array.isArray(siteOrderByCategory?.[category.id])')
    expect(s).not.toMatch(/= workspaceLayoutV2\?\.blockOverrides\?\.\[/)
    expect(s).toContain('Object.hasOwn(workspaceLayoutV2.blockOverrides, sourceCategoryId)')
  })

  it('G2: QoE 无样本不编造满分与极佳', () => {
    const qoe = src('src/lib/video-qoe-telemetry.ts')
    expect(qoe).toContain("if (!hasRealSample) return { score: null, status: 'unknown' }")
    expect(qoe).toContain('healthScore: number | null')
    expect(qoe).toContain("let networkType = 'unknown'")
    expect(qoe).not.toContain('let watchTimeMs = 1000')
    const sentinel = src('src/components/video-network-sentinel.tsx')
    expect(sentinel).toContain("metrics.healthScore !== null ? `${metrics.healthScore}分` : '暂无样本'")
    expect(sentinel).toContain("text: '暂无样本'")
  })

  it('G3: 模式级否定守卫（换键名/去?. /||变体）', () => {
    const nav = src('src/components/navigation-content.tsx')
    expect(nav).not.toMatch(/categoryTitleMap\[[^\]]+\] \|\|/)
    expect(nav).not.toMatch(/categoryTitleMap\[[^\]]+\] \?\?/)
    const panel = src('src/components/plugins/plugin-url-health-panel.tsx')
    expect(panel).not.toMatch(/(?<!hasOwn\(prev, [^)]+\) \? )prev\[[^\]]+\]\?\./)
    expect(panel).not.toMatch(/\b\w+ in prev\b/)
    const adminPlugins = src('src/app/admin/plugins/page.tsx')
    expect(adminPlugins).not.toMatch(/\b\w+(?:\.\w+)? in prev\b/)
    const presets = src('src/lib/modular/diy-presets.ts')
    expect(presets).not.toMatch(/mergedPinnedSitesMap\[[^\]]+\] \|\| \[\]/)
    expect(presets).not.toMatch(/mergedPinnedSitesMap\[[^\]]+\] \?\? \[\]/)
    const diy = src('src/lib/modular/use-home-diy.ts')
    expect(diy).not.toMatch(/prevOrderMap\[[^\]]+\] \?\? \[\]/)
    expect(diy).not.toMatch(/prevOrderMap\[[^\]]+\] \|\| \[\]/)
    const dash = src('src/app/admin/AdminDashboardClient.tsx')
    expect(dash).not.toMatch(/security\?\.[a-zA-Z.]+ \?\? 0/)
    expect(dash).not.toMatch(/metrics24h\?\.[a-zA-Z]+ \?\? 0/)
    const videos = src('src/app/admin/videos/page.tsx')
    expect(videos).not.toMatch(/overview\?\.[a-zA-Z]+ \?\? 0/)
  })

  it('G4: declarative payload 状态优先于静态配置', () => {
    const w = src('src/components/modular/modules/declarative-widget.tsx')
    expect(w).toContain('const effectiveStatus = payloadStatus ?? config?.status')
    expect(w).toContain('wrapperStatus')
  })
})

describe('fullscan 第 17 轮 H1–H4 残留清零', () => {
  it('H1: 写侧 __proto__ 赋值改 setOwnRecordValue', () => {
    const section = src('src/components/navigation-category-section.tsx')
    expect(section).toContain('setOwnRecordValue(next, key, nextCount)')
    expect(section).not.toMatch(/next\[key\] = nextCount/)
    const ws = src('src/lib/modular/workspace-layout-v2.ts')
    expect(ws).toContain('setOwnRecordValue(nextOverrides,')
    expect(ws).not.toMatch(/nextOverrides\[[^\]]+\] = \{/)
    const diy = src('src/lib/modular/use-home-diy.ts')
    expect(diy).toContain('setOwnRecordValue(nextOrderMap,')
    expect(diy).not.toMatch(/nextOrderMap\[[^\]]+\] =/)
    const presets = src('src/lib/modular/diy-presets.ts')
    expect(presets).toContain('setOwnRecordValue(out, k,')
    expect(presets).not.toMatch(/out\[k\] =/)
    const pack = src('src/lib/modular/declarative-layout-pack.ts')
    expect(pack).toContain('setOwnRecordValue(nextOverrides,')
    const starter = src('src/lib/modular/starter-preset-packs.ts')
    expect(starter).toContain('setOwnRecordValue(blockOverrides,')
  })

  it('H2/H3/H4: 口径残留与 sentinel 未知态', () => {
    const ws = src('src/lib/modular/workspace-layout-v2.ts')
    expect(ws).toContain('Object.hasOwn(legacyPhase1.blockOverrides, id)')
    const diy = src('src/lib/modular/use-home-diy.ts')
    expect(diy).toContain('Object.hasOwn(nextV2.blockOverrides, containerId)')
    const sentinel = src('src/components/video-network-sentinel.tsx')
    expect(sentinel).toContain('|| statusStyles.unknown')
    expect(sentinel).not.toContain('|| statusStyles.good')
    expect(sentinel).toContain("metrics.networkType === 'unknown' ? '未知'")
    const qoe = src('src/lib/video-qoe-telemetry.ts')
    expect(qoe).toContain("健康分为 null 且 status='unknown'")
  })

  it('G4 取数层保 status 与 G3 去?. /|| 变体守卫', () => {
    const w = src('src/components/modular/modules/declarative-widget.tsx')
    expect(w).toContain('Array.isArray(json.items) ? json : [json]')
    expect(w).not.toContain('json.items || [json]')
    expect(w).toContain("layout === 'status-badge' && (wrapperStatus || config?.status)")
    const section = src('src/components/navigation-category-section.tsx')
    expect(section).not.toMatch(/categoryDensityOverrides\?\.\[category\.id\]/)
    expect(section).not.toMatch(/revealCounts\[key\] \|\|/)
    expect(section).not.toMatch(/next\[key\] \|\|/)
    expect(section).not.toMatch(/!!expandedGroups\[/)
    const panel = src('src/components/plugins/plugin-url-health-panel.tsx')
    expect(panel).not.toMatch(/(?<!hasOwn\(prev, [^)]+\) \? )prev\[[^\]]+\]\./)
    const dash = src('src/app/admin/AdminDashboardClient.tsx')
    expect(dash).not.toMatch(/security\?\.tokenStats\.[a-z]+ \|\| 0/)
    expect(dash).not.toMatch(/security\?\.tokenStats\.[a-z]+ \?\? 0/)
    const videos = src('src/app/admin/videos/page.tsx')
    expect(videos).not.toMatch(/overview\?\.historyCount \|\| 0/)
    const manifest = readFileSync(join(ROOT, '..', '..', 'packages', 'core', 'src', 'plugin-manifest.ts'), 'utf8')
    expect(manifest).not.toMatch(/\bkey in (baseTokens|targetTokens)\b/)
  })
})

describe('fullscan 第 18 轮行为级守卫（__proto__ 键真实调用）', () => {
  it('normalizeTag/canonicalizeTag 对原型名标签返回字符串不崩溃', async () => {
    const { normalizeTag, canonicalizeTag } = await import('../src/lib/tag-hygiene')
    expect(normalizeTag('constructor')).toBe('constructor')
    expect(typeof normalizeTag('__proto__')).toBe('string')
    expect(canonicalizeTag('constructor')).toBe('constructor')
    expect(typeof canonicalizeTag('c#')).toBe('string')
  })

  it('togglePinnedSiteInCategory 对 __proto__ 分类建 own 属性且读回正确', async () => {
    const { togglePinnedSiteInCategory } = await import('../src/lib/modular/diy-presets')
    const out = togglePinnedSiteInCategory({}, '__proto__', 'site-1')
    expect(Object.hasOwn(out, '__proto__')).toBe(true)
    expect(out['__proto__']).toEqual(['site-1'])
    expect(JSON.parse(JSON.stringify(out))['__proto__']).toEqual(['site-1'])
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
  })

  it('QoE 无样本健康分为 null 且 status=unknown', async () => {
    const { createQoETracker } = await import('../src/lib/video-qoe-telemetry')
    const m = createQoETracker('v1', 'm1').getMetrics()
    expect(m.healthScore).toBeNull()
    expect(m.status).toBe('unknown')
    expect(m.ttfbMs).toBeNull()
    expect(m.estimatedBandwidthMbps).toBeNull()
    expect(m.networkType).toBe('unknown')
    expect(m.sampled).toBe(false)
  })

  it('写侧守卫模式级：已登记文件无裸 Record 变量键赋值', () => {
    const files = [
      'src/lib/modular/workspace-layout-v2.ts',
      'src/lib/modular/use-home-diy.ts',
      'src/lib/modular/diy-presets.ts',
      'src/lib/modular/declarative-layout-pack.ts',
      'src/lib/modular/starter-preset-packs.ts',
      'src/lib/modular/category-combine.ts',
      'src/lib/modular/layout-sync.ts',
      'src/lib/modular/user-scenes.ts',
    ]
    for (const f of files) {
      const s = src(f)
      expect(s, f).not.toMatch(/\b(nextOverrides|nextOrderMap|mergedPinnedSitesMap|out|next|byCategory|mergedInline|cleanedOverrides|blockOverrides|inlineCustomSites)\[(?!i\])[^\]]+\] =/)
    }
  })
})

describe('fullscan 第 19 轮 F1–F15 残留清零', () => {
  it('F1/F2 图类真值初始化崩溃点已改 Array.isArray + setOwnRecordValue', () => {
    expect(src('src/components/graph/knowledge-star-map-modal.tsx')).not.toMatch(/if \(!sitesByCategory\[catKey\]\)/)
    expect(src('src/lib/video-concept-graph-navigator.ts')).not.toMatch(/if \(!adjacencyMap\[[uv]\]\)/)
    expect(src('src/lib/video-concept-graph-navigator.ts')).not.toMatch(/distances\[n\.id\] = Infinity/)
  })

  it('F3 crdt-sync videoProgress/clock 写侧 setOwnRecordValue', () => {
    expect(src('src/lib/crdt-sync.ts')).not.toMatch(/state\.videoProgress\[videoId\] = progress/)
    expect(src('src/lib/crdt-sync.ts')).not.toMatch(/this\.clock\[(clientId|this\.clientId|op\.clientId)\] =/)
  })

  it('F4 knowledge-graph hubs/authorities 写侧 setOwnRecordValue', () => {
    expect(src('src/lib/knowledge-graph.ts')).not.toMatch(/(hubs|authorities)\[(id|targetId|sourceId)\] =/)
  })

  it('F5–F9 点名漏修点写侧 setOwnRecordValue', () => {
    expect(src('src/app/sites/sites-directory.tsx')).not.toMatch(/out\[site\.id\] = \{/)
    expect(src('src/components/video-content.tsx')).not.toMatch(/nextState\[s\.id\] =/)
    expect(src('src/lib/modular/use-display-mode.ts')).not.toMatch(/overrides\[categoryId\] = clean/)
    expect(src('src/lib/modular/declarative-layout-pack.ts')).not.toMatch(/validatedInline\[siteId\.trim\(\)\] =/)
    expect(src('src/lib/modular/diy-presets.ts')).not.toMatch(/catScores\[cat\.id\] =/)
  })

  it('F12 core modular 缺字段判定改 hasOwn', () => {
    const { readFileSync } = require('node:fs') as typeof import('node:fs')
    const { join } = require('node:path') as typeof import('node:path')
    const core = readFileSync(join(process.cwd(), 'packages/core/src/modular.ts'), 'utf8')
    expect(core).not.toMatch(/!\(item\.key in raw\)/)
    expect(core).toMatch(/Object\.hasOwn\(raw, item\.key\)/)
  })

  it('F15 单分类 normalizedEntropy 归 0 不报完美均匀', () => {
    expect(src('src/lib/modular/diy-presets.ts')).not.toMatch(/normalizedEntropy = maxEntropy > 0 \? Number\(\(shannonEntropy \/ maxEntropy\)\.toFixed\(3\)\) : 1\.0/)
  })

  it('F9 通用写侧守卫（硬化）：变量键赋值默认命中，白名单外零命中', () => {
    // 扫描 overlay/api/core 三棵源码树（先剥块注释与整行注释）：
    // 一切变量键赋值默认命中——含复合赋值、嵌套括号键、成员/大写根、
    // cast/括号/调用根（`) [` 形态）；另扫 Reflect.set 与 Object.assign。
    // 仅豁免：数字字面量键、引号字面量键（'__proto__' 字面量除外）、
    // 纯数值下标变量（i/j/idx/index/pos）、.length-1 数组尾下标。
    // 白名单逐条登记闭合键域理由；新增裸赋值必须改 setOwnRecordValue
    // 或在此登记理由。
    const { readdirSync, readFileSync, statSync } = require('node:fs') as typeof import('node:fs')
    const { join } = require('node:path') as typeof import('node:path')
    const roots: Array<[string, string]> = [
      ['ov', join(process.cwd(), 'apps/web-overlay/src')],
      ['api', join(process.cwd(), 'apps/api/src')],
      ['core', join(process.cwd(), 'packages/core/src')],
    ]
    const walk = (d: string): string[] => {
      const out: string[] = []
      for (const e of readdirSync(d)) {
        const p = join(d, e)
        if (statSync(p).isDirectory()) out.push(...walk(p))
        else if (/\.(ts|tsx)$/.test(e) && !/\.test\./.test(e)) out.push(p)
      }
      return out
    }
    const stripComments = (text: string): string =>
      text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
    const assignRe = /(?<![\w.])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\[((?:[^\[\]]|\[[^\]]*\])+)\]\s*(\+\+|--|\+=|-=|\*=|\/=|%=|\?\?=|\|\|=|&&=|=(?![=>]))/g
    const castRootRe = /\)\s*\[((?:[^\[\]]|\[[^\]]*\])+)\]\s*(\+\+|--|\+=|-=|\*=|\/=|%=|\?\?=|\|\|=|&&=|=(?![=>]))/g
    const ALLOW = new Set([
      // 闭合枚举键（kind/status/verdict/bucket/channel/bp 等内部联合类型）
      'api:client-errors.ts :: byKind[e.kind] +=',
      'api:drama/ranking-lists.ts :: lists[kind] =',
      'api:jobs/tasks/drama-rankings.task.ts :: dateModified[config.kind] =',
      'api:jobs/tasks/drama-rankings.task.ts :: errors[config.kind] =',
      'api:jobs/tasks/drama-rankings.task.ts :: listSummaries[config.kind] =',
      'api:jobs/tasks/drama-rankings.task.ts :: parsed[config.kind] =',
      'api:metrics.ts :: blockedByReason[reason] =',
      'api:metrics.ts :: byOutcome[outcome] =',
      'api:plugin-audit.ts :: brokenByReason[kind] =',
      'api:routes/crawl-operations.ts :: aiModeration.verdicts[ai.verdict] ++',
      'core:audit-queue.ts :: job.progress[bucket] +=',
      'core:channels.ts :: out[c] =',
      'core:fusion.ts :: hit.contributions[c.channel] =',
      'core:linucb.ts :: out[channel] =',
      'core:linucb.ts :: weights[channel] =',
      'core:probe-metrics.ts :: byKind[sample.kind] =',
      'core:query-intent.ts :: inferredFacets[k] =',
      'core:query-intent.ts :: inferredFacets[rule.facetKey] =',
      'ov:app/admin/plugins/page.tsx :: counts[alert.kind] +=',
      'ov:app/admin/site/page.impl.tsx :: fileRefs.current[kind] =',
      'ov:app/hot/hot-view.tsx :: failed[key] =',
      'ov:components/algorithm-lab/linucb-panel.tsx :: out[ch] =',
      'ov:components/bookmark-importer-meta.ts :: groups[key] =',
      'ov:components/bookmark-importer.tsx :: byStatus[item.status] ++',
      'ov:components/modular/widget-config-modal.tsx :: defaults[s.key] =',
      'ov:components/similar-hub-client.tsx :: counts[s.scenarioGroup] +=',
      'ov:lib/enrich-review.ts :: selection[row.key] =',
      'ov:lib/growth.ts :: counts[k as GrowthFeature] =',
      'ov:lib/growth.ts :: day.counts[kind] =',
      'ov:lib/growth.ts :: profile.features[kind] =',
      'ov:lib/import-dedup-report.ts :: counts[verdict] ++',
      'ov:lib/import-dedup-report.ts :: groups[key] =',
      'ov:lib/import-health-probe.ts :: counts[bucket] +=',
      'ov:lib/linucb.ts :: out[channel] =',
      'ov:lib/linucb.ts :: weights[channel] =',
      'ov:lib/modular/declarative-layout-pack.ts :: nextBreakpoints[bp] =',
      'ov:lib/modular/use-display-mode.ts :: fields[key] =',
      'ov:lib/modular/workspace-layout-v2.ts :: nextBreakpoints[bp] =',
      'ov:lib/modular/workspace-layout-v2.ts :: prev[bp] =',
      'ov:lib/modular/workspace-layout-v2.ts :: previousLayout[bp] =',
      // 数值下标/数组元素写（键为算术或索引变量，__proto__ 不可达）
      'api:metrics.ts :: secondCounts[slot] ++',
      'api:metrics.ts :: secondCounts[slot] =',
      'api:metrics.ts :: secondTimestamps[slot] =',
      'api:routes/workspaces.ts :: members[existingIdx] =',
      'core:crdt-sync.ts :: targetCat.items[itemIdx] =',
      'core:linucb.ts :: augmented[col] =',
      'core:linucb.ts :: augmented[maxRow] =',
      'core:linucb.ts :: dp[i + L] =',
      'core:linucb.ts :: prev[i + L] =',
      'core:linucb.ts :: pure[i + L] =',
      'core:semantic-clustering.ts :: counts[c] =',
      'core:semantic-clustering.ts :: targetCentroid[d] =',
      'core:speculative-intent/hash-calc.ts :: padded[len] =',
      'ov:app/api/videos/[id]/items/route.ts :: updatedSubs[subIndex] =',
      'ov:app/ask/ask-view.tsx :: next[seg.index] =',
      'ov:components/video-flashcard-deck.tsx :: copy[currentIndex] =',
      'ov:hooks/use-favorites-folder-manager.ts :: list[target] =',
      'ov:hooks/use-favorites-folder-manager.ts :: reordered[target] =',
      'ov:hooks/useFavorites.ts :: merged[at] =',
      'ov:lib/crdt-sync.ts :: targetCat.items[itemIdx] =',
      'ov:lib/favorites-sync-outbox.ts :: list[prevIdx] =',
      'ov:lib/favorites-sync.ts :: merged[f] =',
      'ov:lib/lab-ldp.ts :: buckets[bucket] +=',
      'ov:lib/linucb.ts :: augmented[col] =',
      'ov:lib/linucb.ts :: augmented[maxRow] =',
      'ov:lib/linucb.ts :: dp[i + L] =',
      'ov:lib/linucb.ts :: prev[i + L] =',
      'ov:lib/linucb.ts :: pure[i + L] =',
      'ov:lib/modular/use-home-diy.ts :: current[digit] =',
      'ov:lib/speculative.ts :: padded[len] =',
      'ov:lib/ssrf-guard.ts :: bytes[i * 2 + 1] =',
      'ov:lib/ssrf-guard.ts :: bytes[i * 2] =',
      'ov:lib/video-danmaku-engine.ts :: this.trackLastX[bestTrack] =',
      'ov:lib/video-harvester.ts :: worst.container[worst.index] =',
      // 内部常量/白名单字段/固定表/复合键/日期键/单字符/已剔危险键
      'api:jobs/tasks/data-retention.task.ts :: tables[t.table] =',
      'api:metrics.ts :: out[`${scope}|${metric}`] =',
      'api:navigation-shards.ts :: out[f] =',
      'api:openapi.ts :: paths[template] =',
      'api:openapi.ts :: responses[status] =',
      'api:openapi.ts :: schemas[item.name] =',
      'api:openapi.ts :: schemas[key] =',
      'api:routes/compare-share.ts :: projected[field] =',
      'api:routes/plugin-presentation.ts :: base[field] =',
      'core:backup-envelope.ts :: counts[key] =',
      'core:diy-layout/sanitize.ts :: out[k.slice(0, 128)] =',
      'core:health-sentinel.ts :: freqMap[char] =',
      'core:plugin-manifest.ts :: out[k] =',
      'core:plugin-manifest.ts :: tokens[key] =',
      'ov:app/admin/site/page.impl.tsx :: )[ section ] =',
      'ov:app/admin/site/page.impl.tsx :: out[key] =',
      'ov:app/api/auth/[...nextauth]/route.ts :: picked[key] =',
      'ov:app/api/hub/[...path]/route.ts :: headers[h] =',
      'ov:app/api/videos/route.ts :: out[k] =',
      'ov:app/api/videos/route.ts :: s[k] =',
      'ov:app/api/videos/route.ts :: vc[k] =',
      'ov:components/similar-sites-explorer.tsx :: next[fbKey] =',
      'ov:lib/favorites-merge.ts :: )[ key as string ] =',
      'ov:lib/growth.ts :: dayStates[k] =',
      'ov:lib/growth.ts :: profile.dayStates[cursor] =',
      'ov:lib/growth.ts :: profile.dayStates[key] =',
      'ov:lib/growth.ts :: profile.days[key] =',
      'ov:lib/growth.ts :: profile.weeks[monday] ??=',
      'ov:lib/health-sentinel.ts :: freqMap[char] =',
      'ov:lib/modular/diy-layout-schema.ts :: next[key] =',
      'ov:lib/modular/diy-layout-schema.ts :: out[long] =',
      'ov:lib/modular/home-diy-storage.ts :: )[ field ] =',
      'ov:lib/modular/home-diy-storage.ts :: target[k] =',
      'ov:lib/personal-home-modules.ts :: features[key] =',
      'ov:lib/plugins/plugin-manifest.ts :: out[k] =',
      'ov:lib/plugins/plugin-manifest.ts :: tokens[key] =',
      'ov:lib/site-settings.ts :: before[key] =',
      'ov:lib/site-settings.ts :: features[key] =',
      'ov:lib/site-settings.ts :: merged[section] =',
      'ov:lib/video-opaque-sandbox.ts :: out[keys[i]] =',
      // Object.assign 固定键源（签名头/Error statusCode/内部 summary）
      'api:jobs.ts :: Object.assign(',
      'api:jobs/tasks/data-retention.task.ts :: Object.assign(',
      'api:storage.ts :: Object.assign(',
      'api:video-catalog.ts :: Object.assign(',
      'ov:app/api/hub/[...path]/route.ts :: Object.assign(',
      'ov:app/api/submissions/route.ts :: Object.assign(',
      'ov:lib/server/hub-session-check.ts :: Object.assign(',
      'ov:lib/server/me-overview.ts :: Object.assign(',
    ])
    const hits: string[] = []
    const exempt = (key: string): boolean =>
      key.includes(',') || // 数组解构 [a, b] = … 非 Record 写
      /^[0-9]+$/.test(key) ||
      /^(i|j|idx|index|pos)$/.test(key) ||
      (/^['"]/.test(key) && !/__proto__/.test(key)) ||
      /\.length\s*-\s*1/.test(key)
    for (const [tag, root] of roots) {
      for (const f of walk(root)) {
        const text = stripComments(readFileSync(f, 'utf8'))
        const rel = f.slice(root.length + 1)
        for (const m of text.matchAll(assignRe)) {
          const key = m[2]!.trim().replace(/\s+/g, ' ')
          if (exempt(key)) continue
          const id = `${tag}:${rel} :: ${m[1]}[${key}] ${m[3]}`
          if (!ALLOW.has(id)) hits.push(id)
        }
        for (const m of text.matchAll(castRootRe)) {
          const key = m[1]!.trim().replace(/\s+/g, ' ')
          if (exempt(key)) continue
          const id = `${tag}:${rel} :: )[ ${key} ] ${m[2]}`
          if (!ALLOW.has(id)) hits.push(id)
        }
        for (const m of text.matchAll(/Reflect\.set\(/g)) {
          const id = `${tag}:${rel} :: Reflect.set(`
          if (!ALLOW.has(id)) hits.push(id)
        }
        for (const m of text.matchAll(/Object\.assign\(/g)) {
          const id = `${tag}:${rel} :: Object.assign(`
          if (!ALLOW.has(id)) hits.push(id)
        }
      }
    }
    expect(hits).toEqual([])
  })

  it('行为：compareVectorClocks 对 proto 名 peer 不误判 EQUAL', async () => {
    const { compareVectorClocks } = await import('../src/lib/crdt-sync')
    expect(compareVectorClocks({}, JSON.parse('{"__proto__":5}'))).toBe('LESS')
    expect(compareVectorClocks(JSON.parse('{"constructor":5}'), {})).toBe('GREATER')
    expect(compareVectorClocks({}, {})).toBe('EQUAL')
  })

  it('行为：子分类路由对 constructor 标题不崩', async () => {
    const { routeVideoToSubcategory } = await import('../src/lib/video-subcategory-router')
    const result = routeVideoToSubcategory({ title: 'React 入门教程' }, [
      { id: 'sub-1', title: 'constructor' },
      { id: 'sub-2', title: '__proto__' },
    ] as never)
    expect(result).toBeDefined()
  })

  it('行为：技术术语查词对 constructor 不误标', async () => {
    const { lookupTechnicalTerm } = await import('../src/lib/video-bilingual-transcriber')
    expect(lookupTechnicalTerm('constructor')).toBeNull()
  })

  it('行为：全空分类不触发熵倾斜惩罚', async () => {
    const { evaluateLayoutErgonomics } = await import('../src/lib/modular/diy-presets')
    const report = evaluateLayoutErgonomics([
      { id: 'c1', title: '甲', items: [] },
      { id: 'c2', title: '乙', items: [] },
      { id: 'c3', title: '丙', items: [] },
    ] as never)
    expect(report.suggestions.join(' ')).not.toMatch(/分布显著倾斜/)
  })

  it('行为：derivePinnedSites 对 __proto__ 分类不崩且保留 own 属性', async () => {
    const { derivePinnedSites } = await import('../src/lib/modular/user-scenes')
    const index = new Map([['site-1', { categoryId: '__proto__' } as never], ['site-2', { categoryId: '__proto__' } as never]])
    const result = derivePinnedSites(['site-1', 'site-2'], index)
    expect(Object.hasOwn(result.byCategory, '__proto__')).toBe(true)
    expect(result.byCategory['__proto__']).toEqual(['site-1', 'site-2'])
    expect(Object.getPrototypeOf(result.byCategory)).toBe(Object.prototype)
  })

  it('行为：computeGraphCentrality 对 __proto__ 节点不产 NaN', async () => {
    const { computeGraphCentrality } = await import('../src/lib/knowledge-graph')
    const graph = {
      nodes: [{ id: '__proto__' }, { id: 'a' }],
      edges: [{ source: '__proto__', target: 'a' }, { source: 'a', target: '__proto__' }],
    } as never
    const { hubs, authorities } = computeGraphCentrality(graph, 3)
    expect(Object.hasOwn(hubs, '__proto__')).toBe(true)
    expect(Number.isFinite(hubs['__proto__'])).toBe(true)
    expect(Number.isFinite(authorities['__proto__'])).toBe(true)
  })

  it('行为：recordSceneUse 对 __proto__ 场景计数为数字', async () => {
    const { recordSceneUse } = await import('../src/lib/scene-usage')
    const store = new Map<string, string>()
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
    } as never
    const usage = recordSceneUse('__proto__', storage)
    expect(usage['__proto__']).toBe(1)
  })
})

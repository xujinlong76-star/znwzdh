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
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  formatIso8601Duration,
  generateVideoObjectSchema,
  generateVideoRssFeed,
  generateVideoSitemapXml,
} from "../src/lib/video-seo";
import { marketplaceKindLabel } from "../src/lib/plugins/marketplace-filters";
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
/** 拆分后的组件族源码拼接：断言钉行为不钉文件位置，拆分不应让守卫假红 */
const srcFamily = (rels: string[]) => rels.map((rel) => src(rel)).join("\n");
const spotlightSrc = () =>
  srcFamily([
    "src/components/search/spotlight-modal.tsx",
    "src/components/search/spotlight-results.tsx",
  ]);
const urlHealthPanelSrc = () =>
  srcFamily([
    "src/components/plugins/plugin-url-health-panel.tsx",
    "src/components/plugins/plugin-url-health/types.ts",
    "src/components/plugins/plugin-url-health/pack-ai-heal.tsx",
    "src/components/plugins/plugin-url-health/pack-deep-panel.tsx",
    "src/components/plugins/plugin-url-health/pack-row-item.tsx",
    "src/components/plugins/plugin-url-health/pack-row-parts.tsx",
    "src/components/plugins/plugin-url-health/pack-tab-lists.tsx",
    "src/components/plugins/plugin-url-health/panel-derivations.ts",
    "src/components/plugins/plugin-url-health/panel-toolbar.tsx",
    "src/components/plugins/plugin-url-health/use-url-health-actions.ts",
    "src/components/plugins/plugin-url-health/use-url-health-batch.ts",
    "src/components/plugins/plugin-url-health/use-url-health-data.ts",
  ]);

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
    const spotlight = spotlightSrc();
    expect(spotlight).not.toContain("platform === 'bilibili' ? 'B站' : 'YouTube'");
    // 注册表短名渲染随 spotlight 拆分迁至 spotlight-results
    expect(src("src/components/search/spotlight-results.tsx")).toContain("VIDEO_PLATFORM_REGISTRY[platform]?.shortName");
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
    // 注册表导入随 spotlight 拆分迁至 spotlight-results，壳与结果组件均不得引 harvester
    expect(src("src/components/search/spotlight-results.tsx")).toContain("from '@/lib/video-platform-registry'");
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
    expect(src("src/components/plugins/plugin-url-health/pack-ai-heal.tsx")).toContain("启发式估算");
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
    expect(src("src/components/plugins/plugin-url-health/types.ts")).toContain("function ownGet");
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
    // #639 facetChips 抽到 lib/site-facets.ts 的 buildFacetChips 后，
    // hasOwn 钉死点随实现 retarget（断言强度不变，仍逐处钉死）。
    expect(src("src/lib/site-facets.ts")).toContain("Object.hasOwn(FACET_LABELS, fKey)");
    expect(src("src/app/search/search-results.tsx")).toContain("Object.hasOwn(CHANNEL_LABELS, channel)");
    expect(src("src/components/home-plugin-spotlight.tsx")).toContain("Object.hasOwn(MARKETPLACE_KIND_LABELS, plugin.kind)");
    expect(src("src/components/plugins/plugin-url-health/pack-ai-heal.tsx")).toContain("Object.hasOwn(CANDIDATE_GRADE_META, rep.grade)");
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
    expect(telemetry.slice(0, telemetry.indexOf("urgentList.length === 0"))).toContain("total === 0");
    expect(src("src/lib/modular/workspace-layout-v2.ts")).toContain("Object.hasOwn(inlineMap, sid)");
    expect(src("src/components/admin/notification-delivery-panel.tsx")).toContain("Object.hasOwn(DELIVERY_META, d.status)");
    expect(src("src/components/ai/site-health-audit-modal.tsx")).toContain("Object.hasOwn(GRADE_META, alt.grade)");
  });
});

describe("第十二轮复扫新发现（N1-N10）", () => {
  it("N1/N4/N7 Record 裸索引否定守卫（裸读再现即红）", () => {
    const panel = urlHealthPanelSrc();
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
    expect(src("src/app/search/search-results-support.tsx")).toContain("Object.hasOwn(PLUGIN_KIND_LABELS, plugin.kind)");
    expect(src("src/app/admin/data/restore/page.impl.tsx")).toContain("Object.hasOwn(REASON_TEXT, reason)");
    expect(src("src/app/admin/site/page.impl.tsx")).toContain("Object.hasOwn(HOME_SECTION_LABELS, key)");
    expect(src("src/components/plugins/plugin-url-health/pack-tab-lists.tsx")).toContain("HTTP {item.status ?? '—'}");
    expect(src("src/components/plugins/plugin-url-health/pack-tab-lists.tsx")).not.toContain("item.status ?? 200");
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
    // 2026-12-11 双设置面合并：preferences/page.tsx 已删，siteTitles/catTitles 的 hasOwn 守卫随画像分区迁入 preference-profile-section（M1 意图不变）
    const prefs = src('src/components/user-center/preference-profile-section.tsx')
    expect(prefs).toContain('Object.hasOwn(siteTitles, id)')
    expect(prefs).toContain('Object.hasOwn(catTitles, c)')
    const settings = src('src/components/user-center/settings-panel.tsx')
    expect(settings).not.toMatch(/boundId in remoteTitles/)
    expect(settings).toContain('Object.hasOwn(remoteTitles, boundId)')
    const batch = src('src/lib/batch-operations.ts')
    expect(batch).toContain('Array.isArray(pinnedMap[categoryId])')
    // 面板拆分后三处守卫分别落在 pack-tab-lists / pack-deep-panel / use-url-health-data
    const panel = src('src/components/plugins/plugin-url-health/pack-tab-lists.tsx')
    expect(panel).toContain('Object.hasOwn(REASON_LABELS,')
    expect(src('src/components/plugins/plugin-url-health/pack-deep-panel.tsx')).toContain('Object.hasOwn(DEEP_VERDICT_LABELS,')
    expect(panel).not.toMatch(/REASON_LABELS\[item\.failureKind\] \?\?/)
    // setter prev 裸读变体守卫（M4 正则缺口）：prev 读取必须经 hasOwn
    const urlHealthData = src('src/components/plugins/plugin-url-health/use-url-health-data.ts')
    expect(urlHealthData).toContain('Object.hasOwn(prev, slug)')
    expect(urlHealthData).not.toMatch(/(?<!hasOwn\(prev, slug\) \? )prev\[slug\]\?\./)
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
    const panel = urlHealthPanelSrc()
    expect(panel).not.toMatch(/slug in prev/)
    expect(panel).not.toMatch(/REASON_LABELS\[[^\]]+\] \|\|/)
    const market = src('src/components/plugin-market-board.tsx')
    // The board delegates to the shared label helper; inherited object keys must not resolve to labels.
    expect(market).toContain('marketplaceKindLabel(kind)')
    for (const kind of ['__proto__', 'constructor', 'toString']) {
      expect(marketplaceKindLabel(kind)).toBe(kind)
    }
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
    const panel = urlHealthPanelSrc()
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
    const panel = urlHealthPanelSrc()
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
    expect(qoe).toContain("if (!hasRealSample) return { score: null, status: 'unknown' }")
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
    const panel = urlHealthPanelSrc()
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


  // F4 与 knowledge-graph/growth 行为用例随 #619 删除无用功能（模块已删）移除；同型 __proto__ 守卫由其余 F 组与行为用例继续覆盖。
  it('F5–F9 点名漏修点写侧 setOwnRecordValue', () => {
    expect(src('src/app/sites/sites-directory.tsx')).not.toMatch(/out\[site\.id\] = \{/)
    expect(src('src/components/video-content.tsx')).not.toMatch(/nextState\[s\.id\] =/)
    expect(src('src/lib/modular/use-display-mode.ts')).not.toMatch(/overrides\[categoryId\] = clean/)
    expect(src('src/lib/modular/declarative-layout-pack.ts')).not.toMatch(/validatedInline\[siteId\.trim\(\)\] =/)
    expect(src('src/lib/modular/diy-presets.ts')).not.toMatch(/catScores\[cat\.id\] =/)
  })

  it('F12 core modular 缺字段判定改 hasOwn', () => {
    const core = readFileSync(join(process.cwd(), 'packages/core/src/modular.ts'), 'utf8')
    expect(core).not.toMatch(/!\(item\.key in raw\)/)
    expect(core).toMatch(/Object\.hasOwn\(raw, item\.key\)/)
  })

  it('F15 单分类 normalizedEntropy 归 0 不报完美均匀', () => {
    expect(src('src/lib/modular/diy-presets.ts')).not.toMatch(/normalizedEntropy = maxEntropy > 0 \? Number\(\(shannonEntropy \/ maxEntropy\)\.toFixed\(3\)\) : 1\.0/)
  })

  // 本测试词法扫描三棵源码树 3000+ 文件，耗时随机器负载波动（实测 17–35s），超时放宽至 120s（断言不变）
  it('G4/G5 通用写侧守卫（词法扫描）：变量键赋值默认命中，白名单外零命中', { timeout: 120_000 }, () => {
    // 扫描 overlay/api/core 三棵源码树。词法剥除注释（状态机区分字符串/
    // 模板/行注释/块注释，行注释内的 /* 不再吞代码）；括号配平扫描键
    // 表达式（任意嵌套）；根形态含标识符链/成员/调用/cast/括号/可选链；
    // 复合赋值与前缀 ++/-- 均命中；另扫 Reflect.set 与 Object.assign
    // （白名单细化到调用点指纹）。仅豁免：数字字面量键、整体单个字符串
    // 字面量键（'__proto__' 除外、拼接不豁免）、循环计数器 i/j/idx、
    // .length-1 数组尾下标、无成员根的纯标识符解构、含 -/+ 的正则字符类。
    const roots: Array<[string, string]> = [
      ['ov', join(process.cwd(), 'apps/web-overlay/src')],
      ['api', join(process.cwd(), 'apps/api/src')],
      ['core', join(process.cwd(), 'packages/core/src')],
    ]
    const walk = (d: string): string[] => {
      const out: string[] = []
      // withFileTypes 免逐项 statSync：本机文件系统 stat 极慢（第 36 轮
      // 实测 statSync 是本守卫 90% 耗时来源，扫描逻辑本身仅约 4s/600 文件）
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isDirectory()) out.push(...walk(p))
        else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p)
      }
      return out
    }
    // 词法剥除注释：字符串/模板内容原样保留，注释替换为空格（保长度）
    const isWsFast = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v' || (c > '\u007f' && /\s/.test(c))
  const isWordFast = (c: string): boolean => {
    const code = c.charCodeAt(0)
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || c === '_' || c === '$'
  }
  // 字符类快表（第 36 轮性能修复：逐字正则 test 是 3000+ 文件扫描的主成本，
  // 语义与原正则逐项等价，仅换判定实现）
  const isAlphaFast = (c: string): boolean => {
    const code = c.charCodeAt(0)
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
  }
  const isTagNameFast = (c: string): boolean => isWordFast(c) || c === '.' || c === '-'
  const stripComments = (text: string, isTsx: boolean): string => {
      const out: string[] = []
      let i = 0
      type St = 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tpl' | 'regex' | 'regexClass' | 'jsxTag' | 'jsxText'
      let state: St = 'code'
      let strReturn: St = 'code'
      // 正则 vs 除法：按前一显著 token 判定（正则字面量内的 // 不得误判行注释）
      let prevSig = ''
      let prevPrevSig = ''
      let prevWord = ''
      let braceDepth = 0
      const exprStack: Array<{ depth: number; ret: St }> = []
      const jsxStack: Array<{ name: string; from: St }> = []
      let tagNamePhase = false
      let tagName = ''
      let tagClosing = false
      let tagFrom: St = 'code'
      let tagPrevChar = ''
      const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'do', 'else', 'yield', 'await', 'instanceof', 'throw'])
      const regexAllowed = (): boolean =>
        prevSig === '' || prevSig === '=>' || '(,=:!&|?{};+-*%^~<>['.includes(prevSig) || REGEX_AFTER_WORD.has(prevWord)
      const tagAllowed = (): boolean =>
        prevSig === '' || prevSig === '=>' || '(,=:!&|?{;['.includes(prevSig) || REGEX_AFTER_WORD.has(prevWord)
      const updSig = (c: string) => {
        if (isWsFast(c)) return
        // 后缀 ++/-- 后是值语境：其后 / 是除法不是正则（b++ / c、arr[0]++ / c 误判修正）
        if ((c === '+' || c === '-') && prevSig === c && (isWordFast(prevPrevSig) || prevPrevSig === '$' || prevPrevSig === ')' || prevPrevSig === ']')) prevSig = ')'
        else if (c === '>' && prevSig === '=') { prevPrevSig = prevSig; prevSig = '=>' }
        else { prevPrevSig = prevSig; prevSig = c }
        prevWord = isWordFast(c) ? prevWord + c : ''
      }
      while (i < text.length) {
        const c = text[i]!
        const n = text[i + 1] ?? ''
        if (state === 'jsxText') {
          // JSX 文本：引号/注释符均为字面文本；< 起标签、{ 起表达式
          if (c === '<' && (isAlphaFast(n) || (n === '/' && /[A-Za-z>]/.test(text[i + 2] ?? '')) || n === '>')) {
            state = 'jsxTag'; tagNamePhase = true; tagName = ''; tagClosing = n === '/'; tagFrom = 'jsxText'; tagPrevChar = ''; out.push(c); i++; continue
          }
          if (c === '{') { exprStack.push({ depth: braceDepth, ret: 'jsxText' }); braceDepth++; state = 'code'; out.push(c); updSig(c); i++; continue }
          out.push(c); i++; continue
        }
        if (state === 'jsxTag') {
          if (c === '"' || c === "'") { strReturn = 'jsxTag'; state = c === '"' ? 'dq' : 'sq'; out.push(c); i++; continue }
          if (c === '{') { exprStack.push({ depth: braceDepth, ret: 'jsxTag' }); braceDepth++; state = 'code'; out.push(c); updSig(c); i++; continue }
          if (tagNamePhase) {
            if (isTagNameFast(c)) { tagName += c; out.push(c); i++; continue }
            tagNamePhase = false
            // 泛型回退：<T,> / <T extends X> / <Array<string>> / <T = string> / 方差前缀非标签
            // （跳空白判定；extends 后紧跟 = 是 JSX 属性、非泛型）
            let pk = i
            while (pk < text.length && isWsFast(text[pk]!)) pk++
            const pkWord = /^[A-Za-z_$][\w$]*/.exec(text.slice(pk, pk + 64))?.[0] ?? ''
            let pk2 = pk + pkWord.length
            while (pk2 < text.length && isWsFast(text[pk2]!)) pk2++
            const pk3Word = /^[A-Za-z_$][\w$]*/.exec(text.slice(pk2, pk2 + 8))?.[0] ?? ''
            let pk3 = pk2 + 1
            while (pk3 < text.length && isWsFast(text[pk3]!)) pk3++
            // = 后 { 区分：类型字面量（空/顶层 : 或 ;，跳字符串与三元冒号）是泛型默认，表达式是 JSX 属性
            let eqBraceGeneric = false
            if (text[pk2] === '=' && text[pk3] === '{') {
              let bd3 = 0
              let br3 = 0
              let pa3 = 0
              let qu3 = 0
              let hasInner = false
              let st3: 'code' | 'sq' | 'dq' | 'tpl' | 'regex' | 'regexClass' = 'code'
              let prevSig3 = '{'
              for (let q3 = pk3; q3 < Math.min(text.length, pk3 + 400); q3++) {
                const c3 = text[q3]!
                if (st3 === 'regex' || st3 === 'regexClass') {
                  if (c3 === '\\') { q3++; continue }
                  if (st3 === 'regex' && c3 === '[') st3 = 'regexClass'
                  else if (st3 === 'regexClass' && c3 === ']') st3 = 'regex'
                  else if (st3 === 'regex' && c3 === '/') { st3 = 'code'; prevSig3 = 'x' }
                  continue
                }
                if (c3 === '/' && (prevSig3 === '{' || '(,=:!&|?;+-*%^~<>['.includes(prevSig3))) { st3 = 'regex'; if (bd3 === 1) hasInner = true; continue }
                if (st3 !== 'code') {
                  if (c3 === '\\') { q3++; continue }
                  if ((st3 === 'sq' && c3 === "'") || (st3 === 'dq' && c3 === '"') || (st3 === 'tpl' && c3 === '`')) st3 = 'code'
                  continue
                }
                if (c3 === "'") { st3 = 'sq'; if (bd3 === 1) hasInner = true; continue }
                if (c3 === '"') { st3 = 'dq'; if (bd3 === 1) hasInner = true; continue }
                if (c3 === '`') { st3 = 'tpl'; if (bd3 === 1) hasInner = true; continue }
                if (c3 === '{') { if (bd3 === 1) hasInner = true; bd3++ }
                else if (c3 === '}') { bd3--; if (bd3 === 0) break }
                else if (bd3 === 1) {
                  if (!isWsFast(c3)) hasInner = true
                  if (c3 === '[') br3++
                  else if (c3 === ']') br3 = Math.max(0, br3 - 1)
                  else if (c3 === '(') pa3++
                  else if (c3 === ')') pa3 = Math.max(0, pa3 - 1)
                  else if (c3 === '?' && text[q3 + 1] !== '.' && text[q3 + 1] !== '?') qu3++
                  else if (c3 === ':' && br3 === 0 && pa3 === 0) { if (qu3 > 0) qu3--; else eqBraceGeneric = true }
                  else if (c3 === ';' && br3 === 0 && pa3 === 0) eqBraceGeneric = true
                }
                if (!isWsFast(c3)) prevSig3 = c3
              }
              if (!hasInner) eqBraceGeneric = true
            }
            // P9b：字符串字面量默认时前向看闭合 > 后是否为 (（泛型箭头参数表）
            let eqQuoteGeneric = false
            if (text[pk2] === '=' && (text[pk3] === '"' || text[pk3] === "'")) {
              let ad3 = 0
              let st4: 'code' | 'sq' | 'dq' = 'code'
              for (let q3 = pk2; q3 < Math.min(text.length, pk2 + 400); q3++) {
                const c3 = text[q3]!
                if (st4 !== 'code') {
                  if (c3 === '\\') { q3++; continue }
                  if ((st4 === 'sq' && c3 === "'") || (st4 === 'dq' && c3 === '"')) st4 = 'code'
                  continue
                }
                if (c3 === "'") { st4 = 'sq'; continue }
                if (c3 === '"') { st4 = 'dq'; continue }
                if (c3 === '<') ad3++
                else if (c3 === '>') {
                  if (ad3 === 0) {
                    let q4 = q3 + 1
                    while (q4 < text.length && isWsFast(text[q4]!)) q4++
                    if (text[q4] === '(') {
                      let pd9 = 0
                      let close9 = -1
                      for (let s9 = q4; s9 < Math.min(text.length, q4 + 1000); s9++) {
                        if (text[s9] === '(') pd9++
                        else if (text[s9] === ')') { pd9--; if (pd9 === 0) { close9 = s9; break } }
                      }
                      if (close9 >= 0) {
                        let r9 = close9 + 1
                        while (r9 < text.length && isWsFast(text[r9]!)) r9++
                        eqQuoteGeneric = (text[r9] === '=' && text[r9 + 1] === '>') || text[r9] === ':'
                      if (eqQuoteGeneric) {
                        // R3：括号内容顶层出现成员写左值 ]= 时非参数表（JSX 文本同形）
                        let bd9 = 0
                        for (let s9 = q4 + 1; s9 < close9; s9++) {
                          const c9 = text[s9]!
                          if (c9 === '{' || c9 === '[' || c9 === '(') bd9++
                          else if (c9 === '}' || c9 === ']' || c9 === ')') bd9--
                          else if (c9 === '=' && bd9 === 0 && text[s9 + 1] !== '=' && text[s9 + 1] !== '>') {
                            let b9 = s9 - 1
                            while (b9 > q4 && isWsFast(text[b9]!)) b9--
                            if (text[b9] === ']') { eqQuoteGeneric = false; break }
                          }
                        }
                      }
                      }
                    }
                    break
                  }
                  ad3--
                }
              }
            }
            // P10b：extends 词后为 > 或 / 是布尔属性，非泛型
            let pk4 = pk2 + pk3Word.length
            while (pk4 < text.length && isWsFast(text[pk4]!)) pk4++
            if (
              c === ',' || c === '<' || text[pk] === '=' ||
              (pkWord === 'extends' && text[pk2] !== '=' && text[pk2] !== '>' && text[pk2] !== '/') ||
              ((tagName === 'in' || tagName === 'const' || tagName === 'out') && (c=>isAlphaFast(c)||c==='_'||c==='$')(text[pk] ?? '') &&
                ((text[pk2] === '>' || text[pk2] === ',') && pkWord !== 'extends' || (pk3Word === 'extends' && text[pk4] !== '>' && text[pk4] !== '/' && text[pk4] !== '=') ||
                  (text[pk2] === '=' && ((text[pk3] !== '"' && text[pk3] !== "'" && (text[pk3] !== '{' || eqBraceGeneric)) || eqQuoteGeneric))))
            ) {
              state = 'code'; out.push(c); updSig(c); i++; continue
            }
          }
          if (c === '>') {
            if (tagClosing) {
              const popped = jsxStack.pop()
              state = popped && popped.from === 'code' ? 'code' : jsxStack.length === 0 ? 'code' : 'jsxText'
            } else if (tagPrevChar === '/') {
              state = tagFrom === 'code' || jsxStack.length === 0 ? 'code' : 'jsxText'
            } else {
              jsxStack.push({ name: tagName, from: tagFrom })
              state = 'jsxText'
            }
            tagPrevChar = ''
            out.push(c); i++; continue
          }
          if (!isWsFast(c)) tagPrevChar = c
          out.push(c); i++; continue
        }
        if (state === 'code') {
          if (c === '/' && n === '/') { state = 'line'; out.push('  '); i += 2; continue }
          if (c === '/' && n === '*') { state = 'block'; out.push('  '); i += 2; continue }
          if (isTsx && c === '<' && (isAlphaFast(n) || n === '>' || (n === '/' && /[A-Za-z>]/.test(text[i + 2] ?? ''))) && tagAllowed()) {
            state = 'jsxTag'; tagNamePhase = true; tagName = ''; tagClosing = n === '/'; tagFrom = 'code'; tagPrevChar = ''; out.push(c); i++; continue
          }
          if (c === '/' && n === '>') { out.push('/>'); prevSig = '>'; prevWord = ''; i += 2; continue }
          if (c === '/' && regexAllowed()) { state = 'regex'; out.push(c); prevSig = '/'; prevWord = ''; i++; continue }
          if (c === "'" && !(isAlphaFast(text[i - 1] ?? '') && isAlphaFast(n))) { strReturn = 'code'; state = 'sq' }
          else if (c === '"') { strReturn = 'code'; state = 'dq' }
          else if (c === '`') state = 'tpl'
          if (c === '{') braceDepth++
          else if (c === '}') {
            braceDepth--
            const top = exprStack[exprStack.length - 1]
            if (top && braceDepth === top.depth) { exprStack.pop(); state = top.ret; out.push(c); i++; continue }
          }
          updSig(c)
          out.push(c); i++; continue
        }
        if (state === 'regex' || state === 'regexClass') {
          out.push(c)
          if (c === '\\') { if (i + 1 < text.length) { out.push(text[i + 1]!); i += 2 } else i++; continue }
          if (state === 'regex' && c === '[') state = 'regexClass'
          else if (state === 'regexClass' && c === ']') state = 'regex'
          else if (state === 'regex' && c === '/') { state = 'code'; prevSig = '/'; prevWord = '' }
          else if (c === '\n') state = 'code' // 未闭合正则按除法回退，避免吞行
          i++; continue
        }
        if (state === 'line') {
          if (c === '\n') { state = 'code'; out.push(c) } else out.push(' ')
          i++; continue
        }
        if (state === 'block') {
          if (c === '*' && n === '/') { state = 'code'; out.push('  '); i += 2; continue }
          out.push(c === '\n' ? c : ' '); i++; continue
        }
        // 字符串/模板内：转义跳过，模板 ${} 嵌套按普通字符处理（键扫描不依赖）
        out.push(c)
        if (c === '\\') { if (i + 1 < text.length) { out.push(text[i + 1]!); i += 2 } else i++; continue }
        if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"')) state = strReturn
        else if (state === 'tpl' && c === '`') state = 'code'
        i++
      }
      return out.join('')
    }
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
      // key 来自字面量品牌资产键数组（logo/favicon/appleTouchIcon/…），非用户输入
      'api:storage.ts :: out.appearance[key] =',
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
      'ov:components/bookmark-importer.tsx :: byStatus[item.status] ++',
      'ov:components/modular/widget-config-modal.tsx :: defaults[s.key] =',
      'ov:components/similar-hub-client.tsx :: counts[s.scenarioGroup] +=',
      'ov:lib/enrich-review.ts :: selection[row.key] =',
      'ov:lib/growth.ts :: counts[k as GrowthFeature] =',
      'ov:lib/growth.ts :: day.counts[kind] =',
      'ov:lib/growth.ts :: profile.features[kind] =',
      'ov:lib/import-dedup-report.ts :: counts[verdict] ++',
      'ov:lib/import-health-probe.ts :: counts[bucket] +=',
      'ov:lib/linucb.ts :: out[channel] =',
      'ov:lib/linucb.ts :: weights[channel] =',
      'ov:lib/modular/declarative-layout-pack.ts :: nextBreakpoints[bp] =',
      'ov:lib/modular/use-display-mode.ts :: fields[key] =',
      'ov:lib/modular/workspace-layout-v2.ts :: nextBreakpoints[bp] =',
      'ov:lib/modular/workspace-layout-v2.ts :: prev[bp] =',
      'ov:lib/modular/workspace-layout-v2.ts :: previousLayout[bp] =',
      // headerName 为闭合联合 'Content-Security-Policy' | '…-Report-Only'
      'ov:proxy.ts :: headers[csp.headerName] =',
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
      'ov:proxy.ts :: headers[csp.headerName] =', // CSP 头名内部常量（enforce/report-only 二选一）
      'api:storage.ts :: out.appearance[key] =', // key 为固定品牌资产字段清单
      'api:jobs/tasks/data-retention.task.ts :: tables[t.table] =',
      'api:metrics.ts :: out[`${scope}|${metric}`] =',
      'api:navigation-shards.ts :: out[f] =',
      'api:openapi.ts :: paths[template] =',
      'api:openapi.ts :: responses[status] =',
      'api:openapi.ts :: schemas[item.name] =',
      'api:openapi.ts :: schemas[key] =',
      'api:routes/compare-share.ts :: projected[field] =',
      'core:backup-envelope.ts :: counts[key] =',
      'core:diy-layout/sanitize.ts :: out[k.slice(0, 128)] =',
      'core:health-sentinel.ts :: freqMap[char] =',
      'core:plugin-manifest.ts :: out[k] =',
      'core:plugin-manifest.ts :: tokens[key] =',
      'ov:app/admin/site/page.impl.tsx :: )[ section ] =',
      'ov:app/admin/site/page.impl.tsx :: out[key] =',
      'ov:app/api/auth/[...nextauth]/route.ts :: picked[key] =',
      'ov:app/api/hub/[...path]/route.ts :: headers[h] =',
      // 2026-12-27 A 方案：投影从 api/videos/route.ts 抽到 lib 共用，
      // k 只来自 CARD_* const 白名单字面量，__proto__ 不可达，白名单随迁。
      'ov:lib/video-card-projection.ts :: out[k] =',
      'ov:lib/video-card-projection.ts :: s[k] =',
      'ov:lib/video-card-projection.ts :: vc[k] =',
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
      'api:openapi.ts :: )[ method ] =', // paths[template]![method]：template/method 均为内部枚举
      'api:video-catalog-main.ts :: )[ video-catalog ] --', // 字符串字面量内 --confirm 前缀误报
      'ov:app/admin/sitelist/page.tsx :: items[currentLocation.itemIndex] =', // 数组元素写
      'ov:app/admin/sitelist/page.tsx :: )[ currentLocation.itemIndex ] =', // 数组元素写（链式下标）
      // Q12 链式成员写检出后登记：键均为 findIndex/循环计数数值下标，__proto__ 不可达
      'ov:app/admin/sitelist/page.tsx :: )[ subCategoryIndex ] =',
      'ov:app/admin/sitelist/page.tsx :: updatedNavigationData[categoryIndex] =',
      'ov:app/admin/sitelist/page.tsx :: )[ targetLocation.subCategoryIndex ] =',
      'ov:app/admin/sitelist/page.tsx :: updatedNavigationData[targetLocation.categoryIndex] =',
      'ov:app/admin/sitelist/page.tsx :: )[ currentLocation.subCategoryIndex ] =',
      'ov:lib/modular/workbench-bridge.ts :: workspace.boards[activeBoardIndex] =',
      'ov:app/api/hub/[...path]/route.ts :: Object.assign( headers, await identitySignatureHeaders( identitySecret, resolvedIdentity, verdict.kind === \'anon\' ? \'x-navhub-anon\' : \'x-navhub-identity\', ), )',
      'ov:app/api/me/[[...path]]/route.ts :: Object.assign(syncHeaders, await identitySignatureHeaders(secret, targetUserId))',
      'ov:app/api/me/[[...path]]/route.ts :: Object.assign(headers, await identitySignatureHeaders(secret, identity))',
      'ov:app/api/me/[[...path]]/route.ts :: Object.assign(headers, await identitySignatureHeaders(secret, parsed.anonId, \'x-navhub-anon\'))',
      'ov:lib/import-dedup-report.ts :: groups[verdict] ++', // DedupVerdict 枚举键
      'ov:lib/link-pack.ts :: )[ A-Za-z0-9_- ] *=', // 正则字符类误报
      'ov:lib/video-code-diff.ts :: )[ j + 1 ] =', // 矩阵数值下标
      // 数值 [index] 写（findIndex/数组位置，__proto__ 不可达；index 不再按名豁免后逐条登记）
      'ov:app/admin/navigation/[id]/categories/[categoryId]/items/page.tsx :: updatedItems[index] =',
      'ov:app/admin/navigation/[id]/items/page.tsx :: items[index] =',
      'ov:app/api/navigation/[id]/items/route.ts :: updatedItems[index] =',
      'ov:app/api/videos/[id]/items/route.ts :: targetItems[index] =',
      'ov:components/display-mode/DisplayModeController.tsx :: layoutOptionRefs.current[index] =',
      'ov:components/display-mode/DisplayModeController.tsx :: surfaceOptionRefs.current[index] =',
      'ov:components/news/news-tab-strip.tsx :: refs.current[index] =',
      'ov:hooks/use-favorites-folder-manager.ts :: reordered[index] =',
      'ov:hooks/use-favorites-folder-manager.ts :: list[index] =',
      'core:audit-queue.ts :: job.results[index] =',
      'ov:components/user-center/custom-sites-view.tsx :: )[ next[index], next[target] ] =', // 数组交换（target=index+dir 数值）
      'ov:components/user-center/custom-sites-view.tsx :: next[index] =', // 同上交换的内层解构检出
      // Object.assign 调用点指纹（固定键源：内部 summary/签名头/Error statusCode）
      'api:jobs.ts :: Object.assign(summary, sideEffects)',
      'api:jobs/tasks/data-retention.task.ts :: Object.assign(summary, sideEffects)',
      'api:jobs/tasks/data-retention.task.ts :: Object.assign(summary, await previewRetentionSideEffects(ctx, preview))',
      'api:storage.ts :: Object.assign(new Error(`引用的上传资源不存在，请重新上传：${references.join("、")}`), { statusCode: 409 })',
      'api:storage.ts :: Object.assign(new Error("站点配置损坏，无法确认资源引用；已禁止清理"), { statusCode: 503 })',
      'api:storage.ts :: Object.assign(new Error("站点配置格式异常，无法确认资源引用；已禁止清理"), { statusCode: 503 })',
      'api:storage.ts :: Object.assign(new Error(message), { statusCode })',
      'api:storage.ts :: Object.assign(new Error(`资源仍被已保存的配置引用：${references.join("、")}，请先替换并保存设置`), { statusCode: 409 })',
      'api:storage.ts :: Object.assign(new Error("存储路径不能为空"), { statusCode: 400 })',
      'api:storage.ts :: Object.assign(new Error("存储路径过长"), { statusCode: 400 })',
      'api:storage.ts :: Object.assign(new Error("存储路径不得含反斜杠"), { statusCode: 400 })',
      'api:storage.ts :: Object.assign(new Error("存储路径不得含 .. 或 . 段、不得含空段"), { statusCode: 400 })',
      'api:storage.ts :: Object.assign( new Error("品牌资产文档只允许经 POST /api/site/asset 上传写入，通用存储接口拒绝直接写入"), { statusCode: 403 }, )',
      // #669 采集确定性终态：固定键 deterministic、目标新建 Error（同 storage.ts statusCode 先例）
      'api:jobs/tasks/crawl-url-queue.task.ts :: Object.assign( new Error("HTTP " + response.status + "（重定向不会自动跟随，请更新候选 URL）"), { deterministic: true }, )',
      'api:jobs/tasks/crawl-url-queue.task.ts :: Object.assign(new Error("落地页响应超过 512KB 上限"), { deterministic: true })',
      'api:video-catalog.ts :: Object.assign( new Error( `关系表条目数 ${total} 超过全量重建上限 ${VIDEO_REBUILD_MAX_ITEMS}；` + `请调大 NAVHUB_VIDEO_REBUILD_MAX，或改用分页接口读取`, ), { statusCode: 413 }, )',
      'ov:app/api/submissions/route.ts :: Object.assign(headers, await identitySignatureHeaders(secret, signedIdentity))',
      'ov:lib/server/hub-session-check.ts :: Object.assign(headers, await identitySignatureHeaders(secret, identity))',
      'ov:lib/server/me-overview.ts :: Object.assign(headers, await identitySignatureHeaders(secret, who))',
      // 2026-12-29 guard-adrift 补登记（清单漂移，非放宽扫描）：
      // changelog counts 键为闭合联合 ChangelogGroup（feat/fix/perf/
      // security/other）：g 来自 GROUP_ORDER 常量、c.g 经加载校验
      // （未知分组抛错），__proto__ 不可达，与 counts[alert.kind] 同类。
      'ov:lib/changelog.ts :: counts[g] =',
      'ov:lib/changelog.ts :: counts[g] +=',
      'ov:lib/changelog.ts :: counts[c.g] +=',
      // feed-log：目标为新建 Error，源为固定键 { reason, ...extra }
      // （extra 类型仅 status/detail），与 storage.ts statusCode 先例同类。
      'ov:lib/seo/feed-log.ts :: Object.assign(new Error(message), { reason, ...extra })',
      // site-sub-links：JSX 数组字面量 return [ <h3/>, ...links.map() ]
      // 被词法扫描误判为 return[...] 下标赋值（内含 sequence++ 后缀），
      // 实为 React 元素数组、无变量键写；指纹随该组件 JSX 变更需重登记。
      "ov:components/site-sub-links.tsx :: return[<h3 key={`h-${group.group}`} id={groupSlug} aria-hidden={!expanded || undefined} style={{ order: expanded ? headerOrder : 9999 } as CSSProperties} className={cn( 'sl-gh', groupIndex > 0 && 'mt-1.5', (!expanded || (query.trim() && !group.links.some((l) => `${l.label} ${l.description ?? ''} ${l.usage ?? ''} ${l.group ?? ''} ${hostOf(l.urlTemplate)}` .toLowerCase() .includes(query.trim().toLowerCase()), ))) && VISUALLY_COLLAPSED, )} > {foldableGroups ? ( <button type=\"button\" aria-expanded={groupOpen} tabIndex={expanded ? undefined : -1} onClick={() => toggleGroup(group.group)} className=\"sl-gb\" > {`${group.group} ${group.links.length} 个 ${groupOpen ? '▾' : '▸'}`} </button> ) : ( `${group.group} ${group.links.length} 个` )} </h3>, ...group.links.map((link) => { const cardOrder = sequence++ const inTop = topIds.has(link.id) const q = query.trim().toLowerCase() const matches = !q || `${link.label} ${link.description ?? ''} ${link.usage ?? ''} ${lGroupFallback(link.group, group.group)} ${hostOf(link.urlTemplate)}` .toLowerCase() .includes(q) const visible = expanded ? (q ? matches : groupOpen) : inTop const mobileCollapsed = expanded && groupIndex === 1 && foldableGroups && !touchedGroups.has(group.group) const isActive = popup?.link.id === link.id const cardClass = cn( !visible && VISUALLY_COLLAPSED, mobileCollapsed && 'sl-mc', ) return ( <SiteOutboundLink key={link.id} href={safeHref(link.urlTemplate)} title={link.label} rel={externalRel} dataHost={hostOf(link.urlTemplate)} ariaDescribedBy={isActive && popup?.mode === 'popover' ? POPOVER_ID : undefined} style={(expanded || inTop ? { order: expanded ? cardOrder : rankOf.get(link.id) } : undefined) as CSSProperties} className={cardClass || undefined} onPointerEnter={(e) => handleCardPointerEnter(e, link, group.group)} onPointerLeave={handleCardPointerLeave} onPointerDown={handleCardPointerDown} onClick={(e) => handleCardClick(e, link, group.group)} onFocus={(e) => { if (lastPointerTypeRef.current === 'touch') return scheduleOpenPopover(e.currentTarget, link, group.group, true) }} onBlur={() => { if (popup?.mode === 'popover') scheduleClosePopover() }} > <img src={iconSrcFor(link)} alt=\"\" loading=\"lazy\" onError={() => handleIconError(link)} /> <b>{link.label}</b> <small>{link.description}</small> </SiteOutboundLink> ) }),] ++",
    ])
    // 数值算术键：操作数仅计数器/数字字面量，且 + 两侧不得同为变量
    // （a+b 字符串拼接可达 __proto__；a+1/a-1 等数值强制转换不可达）
    const isNumericKey = (key: string): boolean => {
      if (!/^[\w$\s+\-*/%().]+$/.test(key)) return false
      const parts = key.split(/(\+|-|\*|\/|%)/).map((s) => s.trim()).filter(Boolean)
      const isNum = (s: string) => /^[0-9]+(\.[0-9]+)?$/.test(s)
      const isVar = (s: string) => /^(i|j|idx|index|pos)$/.test(s)
      for (let n = 0; n < parts.length; n++) {
        const part = parts[n]!
        if (part === '+' || part === '-' || part === '*' || part === '/' || part === '%') {
          if (part === '+' && !isNum(parts[n - 1] ?? '') && !isNum(parts[n + 1] ?? '')) return false
        } else if (!isNum(part) && !isVar(part)) return false
      }
      return parts.length > 0
    }
    const exempt = (key: string, rootName: string): boolean =>
      key === '' || // 类型标注 Type[] =
      // 纯标识符解构仅在无成员根时豁免（obj[a,b]= 是逗号运算符写，键实为 b）
      (rootName === ')' && /^[A-Za-z_$][\w$]*(\s*,\s*[A-Za-z_$][\w$]*)+$/.test(key)) ||
      isNumericKey(key) ||
      // 引号键仅「整体为单个字符串字面量」豁免（"x"+k 拼接不豁免；'__proto__' 字面量
      // 不豁免；含反斜杠转义不豁免——'__pro\x74o__' 可编码出 __proto__）
      (/^(['"])((?:(?!\1)[^\\]|\\.)*)\1$/.test(key) && !/__proto__/.test(key) && !key.includes('\\')) ||
      /\.length\s*-\s*1/.test(key) ||
      // 正则字符类（仅含范围 - 的类豁免）：a+b 无空格拼接、k/2、k+"/x" 均不豁免
      (/^[\w^+\-/\\]+$/.test(key) && key.includes('-'))
    const OP_RE = /^(\+\+|--|\*\*=|>>>=|>>=|<<=|\+=|-=|\*=|\/=|%=|&=|\^=|\|=|\?\?=|\|\|=|&&=|=(?![=>]))/
    const hits: string[] = []
    for (const [tag, root] of roots) {
      for (const f of walk(root)) {
        const rawText = readFileSync(f, 'utf8')
        // 无注释标记的文件剥注释恒等（标记在字符串内也只会多走全量剥离，
        // 不会漏剥）——跳过逐字状态机（第 36 轮性能修复，语义不变）
        const text = rawText.includes('//') || rawText.includes('/*')
          ? stripComments(rawText, f.endsWith('.tsx'))
          : rawText
        const rel = f.slice(root.length + 1)
        // 括号配对：从每个 [ 本地扫描并缓存嵌套配对。不能从文件头做
        // 全局引号状态预计算——JSX 文本撇号/正则内引号会把后续代码吞进
        // “字符串”造成漏检（第 38 轮 fresh review 实证）。本地扫描的
        // 引号状态只在该括号表达式内成立；缓存使总成本保持线性级。
        const bracketMatchCache = new Map<number, number>()
        const REGEX_WORDS_LOCAL = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'do', 'else', 'yield', 'await', 'instanceof', 'throw'])
        const findBracketMatch = (startIdx: number): number | undefined => {
          const cached = bracketMatchCache.get(startIdx)
          if (cached !== undefined) return cached === -1 ? undefined : cached
          const stack: number[] = [startIdx]
          let state: 'code' | 'sq' | 'dq' | 'tpl' | 'regex' | 'regexClass' = 'code'
          const tplBraceDepths: number[] = []
          let braceDepth = 0
          let sig = '['
          let prevSig = ''
          let sigRun = 0
          let sigWord = ''
          for (let bi = startIdx + 1; bi < text.length; bi++) {
            const bc = text[bi]!
            if (state === 'sq' || state === 'dq') {
              if (bc === '\\') bi++
              else if (bc === (state === 'sq' ? "'" : '"') || bc === '\n') state = 'code'
              continue
            }
            if (state === 'tpl') {
              if (bc === '\\') bi++
              else if (bc === '`') state = 'code'
              else if (bc === '$' && text[bi + 1] === '{') {
                braceDepth++
                tplBraceDepths.push(braceDepth)
                state = 'code'
                sig = '{'
                bi++
              }
              continue
            }
            if (state === 'regex' || state === 'regexClass') {
              if (bc === '\\') bi++
              else if (state === 'regex' && bc === '[') state = 'regexClass'
              else if (state === 'regexClass' && bc === ']') state = 'regex'
              else if (state === 'regex' && (bc === '/' || bc === '\n')) { state = 'code'; sig = '/' }
              continue
            }
            // 引号只在表达式位置开启字符串：JSX 文本撇号（don't）前是字母，
            // 不是字符串起点（第 39 轮 P2）
            const exprPos = '(,=:!&|?{};+-*%^~<>['.includes(sig) || REGEX_WORDS_LOCAL.has(sigWord)
            if (bc === "'" && (exprPos || sig === '.')) { state = 'sq'; continue }
            if (bc === '"' && (exprPos || sig === '.')) { state = 'dq'; continue }
            if (bc === '`' && (exprPos || sig === '.' || sigWord !== '')) { state = 'tpl'; continue }
            const jsxClose = sig === '<' && /[A-Za-z>]/.test(text[bi + 1] ?? '')
            const postIncDec = (sig === '+' || sig === '-') && sigRun === 2
            const numberDot = sig === '.' && /[0-9]/.test(prevSig)
            if (bc === '/' && (exprPos || (sig === '.' && !numberDot)) && !jsxClose && !postIncDec) { state = 'regex'; continue }
            if (bc === '{') braceDepth++
            else if (bc === '}') {
              if (tplBraceDepths[tplBraceDepths.length - 1] === braceDepth) {
                tplBraceDepths.pop()
                state = 'tpl'
              }
              braceDepth--
            } else if (bc === '[') stack.push(bi)
            else if (bc === ']') {
              const open = stack.pop()
              if (open === undefined) return undefined
              bracketMatchCache.set(open, bi)
              if (stack.length === 0) return bi
            }
            if (!isWsFast(bc)) { sigRun = bc === sig && (bc === '+' || bc === '-') ? sigRun + 1 : 1; prevSig = sig; sig = bc; sigWord = isWordFast(bc) ? sigWord + bc : '' }
          }
          // 不平衡括号失败缓存：栈上全部 [ 记 -1，避免逐个重扫到 EOF 的二次方
          for (const open of stack) bracketMatchCache.set(open, -1)
          return undefined
        }
        // 外层状态机跳过字符串/正则/JSX 文本内容（正则内 [ 不触发扫描，失衡不关守卫）；
        // 括号配平找每个 [ 的配对 ]（跳过字符串内 ]），其后跳空白找赋值算子
        const isTsx = f.endsWith('.tsx')
        type SSt = 'code' | 'sq' | 'dq' | 'tpl' | 'regex' | 'regexClass' | 'jsxTag' | 'jsxText'
        let scanState: SSt = 'code'
        let strRet: SSt = 'code'
        const exprStack: Array<{ depth: number; ret: SSt }> = []
        const jsxStack: Array<{ name: string; from: SSt }> = []
        let braceDepth = 0
        let tagNamePhase = false
        let tagName = ''
        let tagClosing = false
        let tagFrom: SSt = 'code'
        let tagPrevChar = ''
        let sig = ''
        let sigPrev = ''
        let sigWord = ''
        const REGEX_WORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'do', 'else', 'yield', 'await', 'instanceof', 'throw'])
        const updSig2 = (c: string) => {
          if (isWsFast(c)) return
          if ((c === '+' || c === '-') && sig === c && (isWordFast(sigPrev) || sigPrev === '$' || sigPrev === ')' || sigPrev === ']')) sig = ')'
          else if (c === '>' && sig === '=') { sigPrev = sig; sig = '=>' }
          else { sigPrev = sig; sig = c }
          sigWord = isWordFast(c) ? sigWord + c : ''
        }
        for (let i = 0; i < text.length; i++) {
          const ch0 = text[i]!
          if (scanState === 'sq' || scanState === 'dq') {
            if (ch0 === '\\') i++
            else if (ch0 === (scanState === 'sq' ? "'" : '"')) scanState = strRet
            continue
          }
          if (scanState === 'tpl') {
            if (ch0 === '\\') i++
            else if (ch0 === '`') scanState = 'code'
            else if (ch0 === '$' && text[i + 1] === '{') { exprStack.push({ depth: braceDepth, ret: 'tpl' }); braceDepth++; scanState = 'code'; i++ }
            continue
          }
          if (scanState === 'regex' || scanState === 'regexClass') {
            if (ch0 === '\\') i++
            else if (scanState === 'regex' && ch0 === '[') scanState = 'regexClass'
            else if (scanState === 'regexClass' && ch0 === ']') scanState = 'regex'
            else if (scanState === 'regex' && ch0 === '/') { scanState = 'code'; sig = '/'; sigWord = '' }
            else if (ch0 === '\n') scanState = 'code'
            continue
          }
          if (scanState === 'jsxText') {
            if (ch0 === '<' && (isAlphaFast(text[i + 1] ?? '') || (text[i + 1] === '/' && /[A-Za-z>]/.test(text[i + 2] ?? '')) || text[i + 1] === '>')) {
              scanState = 'jsxTag'; tagNamePhase = true; tagName = ''; tagClosing = text[i + 1] === '/'; tagFrom = 'jsxText'; tagPrevChar = ''; continue
            }
            if (ch0 === '{') { exprStack.push({ depth: braceDepth, ret: 'jsxText' }); braceDepth++; scanState = 'code'; updSig2(ch0); continue }
            continue
          }
          if (scanState === 'jsxTag') {
            if (ch0 === '"' || ch0 === "'") { strRet = 'jsxTag'; scanState = ch0 === '"' ? 'dq' : 'sq'; continue }
            if (ch0 === '{') { exprStack.push({ depth: braceDepth, ret: 'jsxTag' }); braceDepth++; scanState = 'code'; updSig2(ch0); continue }
            if (tagNamePhase) {
              if (isTagNameFast(ch0)) { tagName += ch0; continue }
              tagNamePhase = false
              let pk = i
              while (pk < text.length && isWsFast(text[pk]!)) pk++
              const pkWord = /^[A-Za-z_$][\w$]*/.exec(text.slice(pk, pk + 64))?.[0] ?? ''
              let pk2 = pk + pkWord.length
              while (pk2 < text.length && isWsFast(text[pk2]!)) pk2++
              const pk3Word = /^[A-Za-z_$][\w$]*/.exec(text.slice(pk2, pk2 + 8))?.[0] ?? ''
              let pk3 = pk2 + 1
              while (pk3 < text.length && isWsFast(text[pk3]!)) pk3++
              let eqBraceGeneric = false
              if (text[pk2] === '=' && text[pk3] === '{') {
                let bd3 = 0
                let br3 = 0
                let pa3 = 0
                let qu3 = 0
                let hasInner = false
                let st3: 'code' | 'sq' | 'dq' | 'tpl' | 'regex' | 'regexClass' = 'code'
                let prevSig3 = '{'
                for (let q3 = pk3; q3 < Math.min(text.length, pk3 + 400); q3++) {
                  const c3 = text[q3]!
                  if (st3 === 'regex' || st3 === 'regexClass') {
                    if (c3 === '\\') { q3++; continue }
                    if (st3 === 'regex' && c3 === '[') st3 = 'regexClass'
                    else if (st3 === 'regexClass' && c3 === ']') st3 = 'regex'
                    else if (st3 === 'regex' && c3 === '/') { st3 = 'code'; prevSig3 = 'x' }
                    continue
                  }
                  if (c3 === '/' && (prevSig3 === '{' || '(,=:!&|?;+-*%^~<>['.includes(prevSig3))) { st3 = 'regex'; if (bd3 === 1) hasInner = true; continue }
                  if (st3 !== 'code') {
                    if (c3 === '\\') { q3++; continue }
                    if ((st3 === 'sq' && c3 === "'") || (st3 === 'dq' && c3 === '"') || (st3 === 'tpl' && c3 === '`')) st3 = 'code'
                    continue
                  }
                  if (c3 === "'") { st3 = 'sq'; if (bd3 === 1) hasInner = true; continue }
                  if (c3 === '"') { st3 = 'dq'; if (bd3 === 1) hasInner = true; continue }
                  if (c3 === '`') { st3 = 'tpl'; if (bd3 === 1) hasInner = true; continue }
                  if (c3 === '{') { if (bd3 === 1) hasInner = true; bd3++ }
                  else if (c3 === '}') { bd3--; if (bd3 === 0) break }
                  else if (bd3 === 1) {
                    if (!isWsFast(c3)) hasInner = true
                    if (c3 === '[') br3++
                    else if (c3 === ']') br3 = Math.max(0, br3 - 1)
                    else if (c3 === '(') pa3++
                    else if (c3 === ')') pa3 = Math.max(0, pa3 - 1)
                    else if (c3 === '?' && text[q3 + 1] !== '.' && text[q3 + 1] !== '?') qu3++
                    else if (c3 === ':' && br3 === 0 && pa3 === 0) { if (qu3 > 0) qu3--; else eqBraceGeneric = true }
                    else if (c3 === ';' && br3 === 0 && pa3 === 0) eqBraceGeneric = true
                  }
                  if (!isWsFast(c3)) prevSig3 = c3
                }
                if (!hasInner) eqBraceGeneric = true
              }
              let eqQuoteGeneric = false
              if (text[pk2] === '=' && (text[pk3] === '"' || text[pk3] === "'")) {
                let ad3 = 0
                let st4: 'code' | 'sq' | 'dq' = 'code'
                for (let q3 = pk2; q3 < Math.min(text.length, pk2 + 400); q3++) {
                  const c3 = text[q3]!
                  if (st4 !== 'code') {
                    if (c3 === '\\') { q3++; continue }
                    if ((st4 === 'sq' && c3 === "'") || (st4 === 'dq' && c3 === '"')) st4 = 'code'
                    continue
                  }
                  if (c3 === "'") { st4 = 'sq'; continue }
                  if (c3 === '"') { st4 = 'dq'; continue }
                  if (c3 === '<') ad3++
                  else if (c3 === '>') {
                    if (ad3 === 0) {
                      let q4 = q3 + 1
                      while (q4 < text.length && isWsFast(text[q4]!)) q4++
                      if (text[q4] === '(') {
                        let pd9 = 0
                        let close9 = -1
                        for (let s9 = q4; s9 < Math.min(text.length, q4 + 1000); s9++) {
                          if (text[s9] === '(') pd9++
                          else if (text[s9] === ')') { pd9--; if (pd9 === 0) { close9 = s9; break } }
                        }
                        if (close9 >= 0) {
                          let r9 = close9 + 1
                          while (r9 < text.length && isWsFast(text[r9]!)) r9++
                          eqQuoteGeneric = (text[r9] === '=' && text[r9 + 1] === '>') || text[r9] === ':'
                          if (eqQuoteGeneric) {
                            // R3：括号内容顶层出现成员写左值 ]= 时非参数表（JSX 文本同形）
                            let bd9 = 0
                            for (let s9 = q4 + 1; s9 < close9; s9++) {
                              const c9 = text[s9]!
                              if (c9 === '{' || c9 === '[' || c9 === '(') bd9++
                              else if (c9 === '}' || c9 === ']' || c9 === ')') bd9--
                              else if (c9 === '=' && bd9 === 0 && text[s9 + 1] !== '=' && text[s9 + 1] !== '>') {
                                let b9 = s9 - 1
                                while (b9 > q4 && isWsFast(text[b9]!)) b9--
                                if (text[b9] === ']') { eqQuoteGeneric = false; break }
                              }
                            }
                          }
                        }
                      }
                      break
                    }
                    ad3--
                  }
                }
              }
              let pk4 = pk2 + pk3Word.length
              while (pk4 < text.length && isWsFast(text[pk4]!)) pk4++
              if (
                ch0 === ',' || ch0 === '<' || text[pk] === '=' ||
                (pkWord === 'extends' && text[pk2] !== '=' && text[pk2] !== '>' && text[pk2] !== '/') ||
                ((tagName === 'in' || tagName === 'const' || tagName === 'out') && (c=>isAlphaFast(c)||c==='_'||c==='$')(text[pk] ?? '') &&
                  ((text[pk2] === '>' || text[pk2] === ',') && pkWord !== 'extends' || (pk3Word === 'extends' && text[pk4] !== '>' && text[pk4] !== '/' && text[pk4] !== '=') ||
                    (text[pk2] === '=' && ((text[pk3] !== '"' && text[pk3] !== "'" && (text[pk3] !== '{' || eqBraceGeneric)) || eqQuoteGeneric))))
              ) {
                scanState = 'code'; updSig2(ch0); continue
              }
            }
            if (ch0 === '>') {
              if (tagClosing) {
                const popped = jsxStack.pop()
                scanState = popped && popped.from === 'code' ? 'code' : jsxStack.length === 0 ? 'code' : 'jsxText'
              } else if (tagPrevChar === '/') {
                scanState = tagFrom === 'code' || jsxStack.length === 0 ? 'code' : 'jsxText'
              } else {
                jsxStack.push({ name: tagName, from: tagFrom })
                scanState = 'jsxText'
              }
              tagPrevChar = ''
              continue
            }
            if (!isWsFast(ch0)) tagPrevChar = ch0
            continue
          }
          // code 态
          if (ch0 === "'" && !(isAlphaFast(text[i - 1] ?? '') && isAlphaFast(text[i + 1] ?? ''))) { strRet = 'code'; scanState = 'sq'; continue }
          if (ch0 === '"') { strRet = 'code'; scanState = 'dq'; continue }
          if (ch0 === '`') { scanState = 'tpl'; continue }
          if (isTsx && ch0 === '<' && (isAlphaFast(text[i + 1] ?? '') || text[i + 1] === '>' || (text[i + 1] === '/' && /[A-Za-z>]/.test(text[i + 2] ?? ''))) && (sig === '' || sig === '=>' || '(,=:!&|?{;['.includes(sig) || REGEX_WORDS.has(sigWord))) {
            scanState = 'jsxTag'; tagNamePhase = true; tagName = ''; tagClosing = text[i + 1] === '/'; tagFrom = 'code'; tagPrevChar = ''; continue
          }
          if (ch0 === '/' && text[i + 1] === '>') { sig = '>'; sigWord = ''; i++; continue }
          if (ch0 === '/' && (sig === '' || '(,=:!&|?{};+-*%^~<>['.includes(sig) || REGEX_WORDS.has(sigWord))) { scanState = 'regex'; continue }
          if (ch0 === '{') braceDepth++
          else if (ch0 === '}') {
            braceDepth--
            const top = exprStack[exprStack.length - 1]
            if (top && braceDepth === top.depth) { exprStack.pop(); scanState = top.ret; continue }
          }
          updSig2(ch0)
          if (ch0 !== '[') continue
          const j = findBracketMatch(i)
          if (j === undefined) continue // 失衡只跳过该 [，不放弃整文件
          // key 延迟到命中候选确认后才物化（大数组字面量上逐 [ 切片是平方级）
          // 算子：跳过任意空白（注释已被剥为空格）后无界匹配
          let p = j + 1
          while (p < text.length && isWsFast(text[p]!)) p++
          let opMatch = OP_RE.exec(text.slice(p, p + 4))
          if (!opMatch) {
            // Q12/R4 链式成员写：] 后成员链（.ident / [..] / ! 段 / 括号包裹 / as 断言）末端赋值算子或后缀 ++/--
            let q12 = p
            let chained = false
            let lastQ12 = -1
            for (;;) {
              // 单调推进守卫：任何一段没有把 q12 向前推就终止链扫描，
              // 防段间回跳死循环（守卫自身挂死比漏检更糟）
              if (q12 <= lastQ12) break
              lastQ12 = q12
              let r12 = q12
              while (r12 < text.length && isWsFast(text[r12]!)) r12++
              if (text[r12] === '!' && text[r12 + 1] !== '=') { q12 = r12 + 1; chained = true; continue }
              if (text[r12] === '.' && (c=>isAlphaFast(c)||c==='_'||c==='$')(text[r12 + 1] ?? '')) {
                r12++
                while (r12 < text.length && isWordFast(text[r12]!)) r12++
                q12 = r12
                chained = true
                continue
              }
              if (text[r12] === '[') {
                let bd12 = 0
                let ok12 = false
                for (let s12 = r12; s12 < Math.min(text.length, r12 + 400); s12++) {
                  if (text[s12] === '[') bd12++
                  else if (text[s12] === ']') { bd12--; if (bd12 === 0) { q12 = s12 + 1; ok12 = true; break } }
                }
                if (ok12) { chained = true; continue }
              }
              if (text[r12] === ')') {
                // 括号包裹目标：向后配平确认 ( 在根之前（包裹当前目标）
                let bd12 = 0
                let open12 = -1
                for (let s12 = r12; s12 >= Math.max(0, r12 - 800); s12--) {
                  if (text[s12] === ')') bd12++
                  else if (text[s12] === '(') { bd12--; if (bd12 <= 0) { open12 = s12; break } }
                }
                if (open12 >= 0 && open12 < i && i - open12 <= 300 && /^[\s(]*[\w$.]*$/.test(text.slice(open12 + 1, i))) { q12 = r12 + 1; chained = true; continue }
                break
              }
              const w12 = /^[A-Za-z_$][\w$]*/.exec(text.slice(r12, r12 + 12))?.[0] ?? ''
              if (w12 === 'as' || w12 === 'satisfies') {
                // (obj[k] as T).x：跳到包裹括号的 ) 后继续链
                let bd12 = 0
                let open12 = -1
                for (let s12 = r12; s12 >= Math.max(0, r12 - 800); s12--) {
                  if (text[s12] === ')') bd12++
                  else if (text[s12] === '(') { bd12--; if (bd12 <= 0) { open12 = s12; break } }
                }
                if (open12 >= 0 && open12 < i) {
                  let pd12 = 0
                  let close12 = -1
                  for (let s12 = open12; s12 < Math.min(text.length, open12 + 4000); s12++) {
                    if (text[s12] === '(') pd12++
                    else if (text[s12] === ')') { pd12--; if (pd12 === 0) { close12 = s12; break } }
                  }
                  // 包裹括号必须真正包住当前 [..]（close12 > j）：foo(...)[0] as T
                  // 里向后找到的 ( 是调用括号、其 ) 在 [ 之前，跳过去会与 [ 段
                  // 互相回跳成死循环（第 36 轮实测 web-vitals-reporter 挂死）。
                  if (close12 > j) { q12 = close12 + 1; chained = true; continue }
                }
                break
              }
              break
            }
            if (chained) {
              let r12 = q12
              while (r12 < text.length && isWsFast(text[r12]!)) r12++
              opMatch = OP_RE.exec(text.slice(r12, r12 + 4)) ?? (/^(\+\+|--)/.exec(text.slice(r12, r12 + 2)) as RegExpExecArray | null)
            }
          }
          let destructureHit = false
          // 解构写（嵌套形态含 ({a:{b:obj[k]}}=src) / [[obj[k]],x]=src / for-of 头 / 参数 / catch）：
          // ] 后为 ,/}/] 时以 d=0 前向配平；= 在 d<0 且紧跟闭合符时算解构写；
          // of/in 词在 d<0 时算 for 头解构写；) 后 { 或 => 且向后上下文为参数/catch 时算参数解构写；
          // ASI 断行仅当不在未闭合括号内；] 后紧跟 = 的普通嵌套成员写由外层 [ 检出
          if (!opMatch && (text[p] === ',' || text[p] === '}' || text[p] === ']')) {
            let plainNested = false
            if (text[p] === ']') {
              let r0 = p + 1
              while (r0 < text.length && isWsFast(text[r0]!)) r0++
              plainNested = text[r0] === '=' && text[r0 + 1] !== '=' && text[r0 + 1] !== '>'
            }
            if (!plainNested) {
              // 向后判未闭合括号（括号内换行非 ASI）
              let parenDepth = 0
              let insideParen = false
              for (let q0 = i - 1; q0 >= Math.max(0, i - 4000); q0--) {
                const c0 = text[q0]!
                if (c0 === ')') parenDepth++
                else if (c0 === '(') { if (parenDepth === 0) { insideParen = true; break } parenDepth-- }
                else if (c0 === ';' && parenDepth === 0) break
              }
              let q = p
              let d = 0
              let lastWasCloser = false
              let closedParenAt = -1
              // 参数头判定（P2 泛型跳过/P3 匿名 function/P6 字符串数字名/P7 extends 排除）
              const paramHeadCache = new Map<string, boolean>()
              const isParamHead = (cpAt: number, arrow: boolean): boolean => {
                const cacheKey = `${cpAt}:${arrow ? 1 : 0}`
                const cached = paramHeadCache.get(cacheKey)
                if (cached !== undefined) return cached
                const result = computeParamHead(cpAt, arrow)
                paramHeadCache.set(cacheKey, result)
                return result
              }
              const computeParamHead = (cpAt: number, arrow: boolean): boolean => {
                let bd = 0
                let parenAt = -1
                for (let q0 = cpAt - 1; q0 >= Math.max(0, cpAt - 4000); q0--) {
                  const c0 = text[q0]!
                  if (c0 === ')' || c0 === ']' || c0 === '}') bd++
                  else if (c0 === '(') { if (bd === 0) { parenAt = q0; break } bd-- }
                  else if (c0 === '[' || c0 === '{') bd--
                }
                if (parenAt < 0 || parenAt >= i) return false
                let beforeParen = text.slice(Math.max(0, parenAt - 400), parenAt)
                // P2：泛型参数表 <...> 向后配平跳过，取泛型名前词（Q4：跳字符串、=> 的 > 不计配平）
                if (beforeParen.replace(/\s+$/, '').endsWith('>')) {
                  // 400 窗内未配平闭合时扩至 4000（长约束）
                  {
                    let ad0 = 0
                    let closed0 = false
                    for (let q0 = beforeParen.length - 1; q0 >= 0; q0--) {
                      const c0 = beforeParen[q0]!
                      if (c0 === '>' && beforeParen[q0 - 1] !== '=') ad0++
                      else if (c0 === '<') { ad0--; if (ad0 === 0) { closed0 = true; break } }
                    }
                    if (!closed0) beforeParen = text.slice(Math.max(0, parenAt - 4000), parenAt)
                  }
                  let ad = 0
                  let ltAt = -1
                  let q0 = beforeParen.length - 1
                  while (q0 >= 0) {
                    const c0 = beforeParen[q0]!
                    if (c0 === '"' || c0 === "'" || c0 === '`') {
                      const qc = c0
                      q0--
                      while (q0 >= 0 && beforeParen[q0] !== qc) { if (beforeParen[q0 - 1] === '\\') q0--; q0-- }
                      q0--
                      continue
                    }
                    if (c0 === '>' && beforeParen[q0 - 1] !== '=') ad++
                    else if (c0 === '<') { ad--; if (ad === 0) { ltAt = q0; break } }
                    q0--
                  }
                  if (ltAt >= 0) beforeParen = beforeParen.slice(0, ltAt)
                }
                // Q5：function* 剥尾随 * 再取词
                const bpTrim = beforeParen.replace(/\s+$/, '')
                const bpForWord = bpTrim.endsWith('*') ? bpTrim.slice(0, -1) : beforeParen
                const wm = /([A-Za-z_$][\w$]*)\s*$/.exec(bpForWord)
                const word = wm ? wm[1]! : ''
                const beforeWord = wm ? bpForWord.slice(0, wm.index) : bpForWord
                const sigBefore = beforeWord.replace(/\s+$/, '').slice(-1)
                const wordBefore = /([A-Za-z_$][\w$]*)\s*$/.exec(beforeWord)?.[1] ?? ''
                // Q8：名为 extends 的方法（成员位）按方法名处理；extends 后成员链（括号配平）排除
                if (word === 'extends' && (sigBefore === '{' || sigBefore === ',' || sigBefore === '}' || sigBefore === ';' || sigBefore === '*' || ['async', 'static', 'get', 'set', 'public', 'private', 'protected', 'readonly', 'abstract', 'override'].includes(wordBefore))) return true
                if (word === 'extends' || wordBefore === 'extends') return false
                {
                  const exIdx = beforeParen.lastIndexOf('extends')
                  if (exIdx >= 0 && !isWordFast(beforeParen[exIdx - 1] ?? '') && !isWordFast(beforeParen[exIdx + 7] ?? '')) {
                    let r8 = exIdx + 7
                    let chainOk = false
                    const skipWs8 = () => { while (r8 < beforeParen.length && isWsFast(beforeParen[r8]!)) r8++ }
                    skipWs8()
                    if ((c=>isAlphaFast(c)||c==='_'||c==='$')(beforeParen[r8] ?? '')) {
                      while (r8 < beforeParen.length && isWordFast(beforeParen[r8]!)) r8++
                      chainOk = true
                      for (;;) {
                        skipWs8()
                        if (r8 >= beforeParen.length) break
                        const c8 = beforeParen[r8]!
                        if (c8 === '.') { r8++; skipWs8(); if (!(c=>isAlphaFast(c)||c==='_'||c==='$')(beforeParen[r8] ?? '')) { chainOk = false; break } while (r8 < beforeParen.length && isWordFast(beforeParen[r8]!)) r8++; continue }
                        if (c8 === '[' || c8 === '(') {
                          const open8 = c8
                          const close8 = c8 === '[' ? ']' : ')'
                          let bd8 = 0
                          let ok8 = false
                          for (; r8 < beforeParen.length; r8++) {
                            if (beforeParen[r8] === open8) bd8++
                            else if (beforeParen[r8] === close8) { bd8--; if (bd8 === 0) { r8++; ok8 = true; break } }
                          }
                          if (!ok8) { chainOk = false; break }
                          continue
                        }
                        chainOk = false
                        break
                      }
                    }
                    if (chainOk && r8 >= beforeParen.replace(/\s+$/, '').length) return false
                  }
                }
                if (word === 'catch' || wordBefore === 'function') return true
                if (word === 'function' && sigBefore !== '.') return true // P3
                if (arrow && (sigBefore === '' || '(,=:!&|?{;'.includes(sigBefore))) return true
                if (word === '' && beforeParen.replace(/\s+$/, '').endsWith(']')) return true
                if (word === '') {
                  // P6：字符串/数字方法名（其前为成员位分隔符）
                  const bp = beforeParen.replace(/\s+$/, '')
                  const lastCh = bp.slice(-1)
                  if (lastCh === '"' || lastCh === "'" || /\d/.test(lastCh)) {
                    let s0 = bp.length - 1
                    if (lastCh === '"' || lastCh === "'") { s0--; while (s0 >= 0 && bp[s0] !== lastCh) s0-- }
                    else while (s0 >= 0 && /[\w.]/.test(bp[s0]!)) s0--
                    const sig2 = bp.slice(0, Math.max(0, s0)).replace(/\s+$/, '').slice(-1)
                    const word2 = /([A-Za-z_$][\w$]*)\s*$/.exec(bp.slice(0, Math.max(0, s0)))?.[1] ?? ''
                    if (sig2 === '{' || sig2 === ',' || sig2 === '}' || sig2 === ';' || sig2 === '*' || ['async', 'static', 'get', 'set', 'public', 'private', 'protected', 'readonly', 'abstract', 'override'].includes(word2)) return true
                  }
                  return false
                }
                if (['if', 'while', 'switch', 'for', 'with'].includes(word)) return false // P5 已知限制：关键字方法名与控制头词法同形，误报安全侧优先保留排除
                if (word === 'await' && wordBefore === 'for') return false
                if (['async', 'static', 'get', 'set', 'public', 'private', 'protected', 'readonly', 'abstract', 'override'].includes(wordBefore)) return true
                return sigBefore === '{' || sigBefore === ',' || sigBefore === '}' || sigBefore === ';' || sigBefore === '*' || sigBefore === '#' || sigBefore === ')' || sigBefore === ']' || sigBefore === '"' || sigBefore === "'" || sigBefore === '`' || sigBefore === '/' || sigBefore === '+' || sigBefore === '-' || sigBefore === '!' || sigBefore === '>' || isWordFast(sigBefore)
              }
              // P1 返回类型标注跳过状态（Q1 对象类型 { 前瞻、Q2 字面量跳过、Q3 case/ASI 终止）
              let inReturnType = false
              let rtAngle = 0
              let rtBrace = 0
              let rtParen = 0
              let rtBracket = 0
              let rtStr: '' | "'" | '"' | '`' = ''
              let rtTplBrace = 0
              let rtPrevSig = ''
              for (; q < text.length; q++) {
                const c2 = text[q]!
                if (q - p > 2000) break
                if (inReturnType) {
                  if (rtStr) {
                    if (c2 === '\\') { q++; continue }
                    if (rtStr === '`' && c2 === '$' && text[q + 1] === '{') { rtTplBrace++; q++; continue }
                    if (rtStr === '`' && c2 === '}' && rtTplBrace > 0) { rtTplBrace--; continue }
                    if (c2 === rtStr && rtTplBrace === 0) { rtStr = ''; rtPrevSig = 'x' }
                    continue
                  }
                  if (c2 === "'" || c2 === '"' || c2 === '`') { rtStr = c2; continue }
                  const rtTop = rtAngle === 0 && rtBrace === 0 && rtParen === 0 && rtBracket === 0
                  if (c2 === '\n' && rtTop && /[\w$>}\])]/.test(rtPrevSig)) {
                    // Q3：顶层换行且类型已完整、下一 token 为标识符 → ASI 终止（重载签名）
                    let r3 = q + 1
                    while (r3 < text.length && isWsFast(text[r3]!)) r3++
                    if ((c=>isAlphaFast(c)||c==='_'||c==='$')(text[r3] ?? '')) break
                  }
                  if (c2 === '=' && text[q + 1] === '>' && rtTop) {
                    if (closedParenAt >= 0 && isParamHead(closedParenAt, true)) destructureHit = true
                    break
                  }
                  if (c2 === '{' && rtTop) {
                    // Q1：前瞻配对 } 后 token 区分对象类型字面量与函数体
                    let bd1 = 0
                    let close1 = -1
                    for (let s1 = q; s1 < Math.min(text.length, q + 2000); s1++) {
                      if (text[s1] === '{') bd1++
                      else if (text[s1] === '}') { bd1--; if (bd1 === 0) { close1 = s1; break } }
                    }
                    let after1 = ''
                    let after1At = -1
                    if (close1 >= 0) {
                      let r1 = close1 + 1
                      while (r1 < text.length && isWsFast(text[r1]!)) r1++
                      after1 = text[r1] ?? ''
                      after1At = r1
                    }
                    let isTypeBrace = after1 === '{' || after1 === ';' || after1 === ':' || after1 === '|' || after1 === '&' || after1 === ')' || after1 === ']' || after1 === '>' || after1 === ',' || after1 === '[' || (after1 === '=' && text[after1At + 1] === '>')
                    if (!isTypeBrace && (after1 === '}' || (c=>isAlphaFast(c)||c==='_'||c==='$')(after1)) && close1 >= 0) {
                      // R1：} 后为 } 或标识符（成员结束/ASI 下一成员）时按内容形态判：
                      // 顶层成员型 : 且无语句特征（赋值/语句关键字/冒号后调用）为类型段
                      let bd1b = 0
                      let top1 = ''
                      let st1: '' | "'" | '"' | '`' = ''
                      for (let s1 = q; s1 <= close1; s1++) {
                        const c1 = text[s1]!
                        if (st1) { if (c1 === '\\') s1++; else if (c1 === st1) st1 = ''; continue }
                        if (c1 === "'" || c1 === '"' || c1 === '`') { st1 = c1; continue }
                        if (c1 === '{') bd1b++
                        else if (c1 === '}') bd1b--
                        else if (bd1b === 1) top1 += c1
                      }
                      isTypeBrace = top1.includes(':') && !/=(?![=>])/.test(top1) && !/\b(return|const|let|var|if|for|while|throw|switch)\b/.test(top1)
                      if (isTypeBrace) {
                        const colonAt = top1.indexOf(':')
                        const parenAt1 = top1.indexOf('(', colonAt)
                        if (parenAt1 >= 0) {
                          let pd1 = 0
                          let pc1 = -1
                          for (let s1 = parenAt1; s1 < top1.length; s1++) {
                            if (top1[s1] === '(') pd1++
                            else if (top1[s1] === ')') { pd1--; if (pd1 === 0) { pc1 = s1; break } }
                          }
                          const afterParen1 = pc1 >= 0 ? top1.slice(pc1 + 1).replace(/^\s+/, '') : ''
                          if (!afterParen1.startsWith('=>')) isTypeBrace = false
                        }
                      }
                    }
                    if (isTypeBrace) {
                      rtBrace++
                      rtPrevSig = '{'
                      continue
                    }
                    if (closedParenAt >= 0 && isParamHead(closedParenAt, false)) destructureHit = true
                    break
                  }
                  if (c2 === ';' && rtTop) break
                  if (c2 === '<') rtAngle++
                  else if (c2 === '>') rtAngle = Math.max(0, rtAngle - 1)
                  else if (c2 === '{') rtBrace++
                  else if (c2 === '}') rtBrace = Math.max(0, rtBrace - 1)
                  else if (c2 === '(') rtParen++
                  else if (c2 === ')') rtParen = Math.max(0, rtParen - 1)
                  else if (c2 === '[') rtBracket++
                  else if (c2 === ']') rtBracket = Math.max(0, rtBracket - 1)
                  if (!isWsFast(c2)) rtPrevSig = c2
                  continue
                }
                if (c2 === ';') break
                if (c2 === ':' && d < 0 && lastWasCloser && closedParenAt >= 0) {
                  // Q3：case 头冒号不入 RT
                  let bd3 = 0
                  let pa3 = -1
                  for (let q0 = closedParenAt - 1; q0 >= Math.max(0, closedParenAt - 4000); q0--) {
                    const c0 = text[q0]!
                    if (c0 === ')' || c0 === ']' || c0 === '}') bd3++
                    else if (c0 === '(') { if (bd3 === 0) { pa3 = q0; break } bd3-- }
                    else if (c0 === '[' || c0 === '{') bd3--
                  }
                  const bp3 = pa3 >= 0 ? text.slice(Math.max(0, pa3 - 60), pa3) : ''
                  const wm3 = /([A-Za-z_$][\w$]*)\s*$/.exec(bp3)
                  const w3 = wm3 ? wm3[1]! : ''
                  const wb3 = wm3 ? (/([A-Za-z_$][\w$]*)\s*$/.exec(bp3.slice(0, wm3.index))?.[1] ?? '') : ''
                  if (w3 === 'case' || wb3 === 'case') break
                  inReturnType = true
                  rtPrevSig = ':'
                  continue
                }
                if (c2 === '>' && d < 0) break // P10c：JSX 标签闭合/语句边界，前向扫描不跨界
                if (c2 === '}' && d < 0 && closedParenAt >= 0) closedParenAt = -1 // P8：) 与 { 之间出现 } 非函数体
                if (c2 === '\n' && d < 0) {
                  // ASI 边界：换行后非 = 即语句结束（括号内 = 续行是解构赋值，放行）
                  let r2 = q + 1
                  while (r2 < text.length && isWsFast(text[r2]!)) r2++
                  if (text[r2] !== '=') break
                }
                if (c2 === '{' && d < 0 && lastWasCloser && closedParenAt >= 0) {
                  if (isParamHead(closedParenAt, false)) destructureHit = true
                  break
                }
                if (c2 === '{' || c2 === '[' || c2 === '(') { d++; lastWasCloser = false }
                else if (c2 === '}' || c2 === ']' || c2 === ')') {
                  d--
                  lastWasCloser = true
                  if (c2 === ')' && d < 0) closedParenAt = q
                } else if (c2 === '=' && d < 0 && lastWasCloser && text[q + 1] !== '=' && text[q + 1] !== '>') {
                  destructureHit = true
                  break
                } else if (d < 0 && lastWasCloser && (c=>isAlphaFast(c)||c==='_'||c==='$')(c2)) {
                  // for 头：模式闭合后 of/in
                  const word = /^[A-Za-z_$][\w$]*/.exec(text.slice(q, q + 8))?.[0] ?? ''
                  if (word === 'of' || word === 'in') { destructureHit = true; break }
                  lastWasCloser = false
                } else if (d < 0 && lastWasCloser && (c2 === '{' || (c2 === '=' && text[q + 1] === '>'))) {
                  if (closedParenAt >= 0 && isParamHead(closedParenAt, c2 === '=')) destructureHit = true
                  break
                } else if (!isWsFast(c2)) lastWasCloser = false
              }
              if (destructureHit) {
                // 目标位判定：成员在默认值 = 右侧或计算键内时是读、非写
                let bd = 0
                let isTarget = true
                for (let q0 = i - 1; q0 >= Math.max(0, i - 4000); q0--) {
                  const c0 = text[q0]!
                  if (c0 === ')' || c0 === ']' || c0 === '}') bd++
                  else if (c0 === '(') { if (bd === 0) { isTarget = false; break } bd-- }
                  else if (c0 === '[') {
                    if (bd === 0) {
                      // 计算键位：[ 前为 { 或 , 且该 [ 配平后的 ] 后为 :
                      let r0 = q0 - 1
                      while (r0 >= 0 && isWsFast(text[r0]!)) r0--
                      let dd = 0
                      let r1 = q0
                      for (; r1 < text.length; r1++) {
                        if (text[r1] === '[') dd++
                        else if (text[r1] === ']') { dd--; if (dd === 0) break }
                      }
                      r1++
                      while (r1 < text.length && isWsFast(text[r1]!)) r1++
                      isTarget = !(text[r1] === ':' && (text[r0] === '{' || text[r0] === ','))
                      break
                    }
                    bd--
                  } else if (c0 === '{') { if (bd === 0) break; bd-- }
                  else if (c0 === '=' && bd === 0 && text[q0 + 1] !== '=' && text[q0 + 1] !== '>' && text[q0 - 1] !== '=' && text[q0 - 1] !== '!' && text[q0 - 1] !== '<' && text[q0 - 1] !== '>') { isTarget = false; break }
                  else if (c0 === ',' && bd === 0) break
                  else if (c0 === ';' && bd === 0) break
                }
                if (isTarget) opMatch = ['='] as unknown as RegExpExecArray
              }
            }
          }
          // 前缀 ++/--：算子在根之前；根形态平衡扫描（标识符/成员/调用/下标/非空断言段可嵌套组合）
          let prefixOp: string | null = null
          if (!opMatch) {
            const before = text.slice(Math.max(0, i - 400), i)
            // 候选算子逐个回退：跳过字符串内的 ++/--（++f("++")[k]）
            const opCandidates: number[] = []
            for (let s0 = 0; s0 + 1 < before.length; s0++) {
              if ((before[s0] === '+' && before[s0 + 1] === '+') || (before[s0] === '-' && before[s0 + 1] === '-')) opCandidates.push(s0)
            }
            const inStringAt = (pos: number): boolean => {
              let ss: '' | "'" | '"' | '`' = ''
              for (let s0 = 0; s0 < pos; s0++) {
                const ch = before[s0]!
                if (ss) {
                  if (ch === '\\') s0++
                  else if (ch === ss) ss = ''
                } else if (ch === "'" || ch === '"' || ch === '`') ss = ch
              }
              return ss !== ''
            }
            let opIdx = -1
            for (let ci = opCandidates.length - 1; ci >= 0; ci--) {
              if (!inStringAt(opCandidates[ci]!)) { opIdx = opCandidates[ci]!; break }
            }
            if (opIdx >= 0) {
              let q = opIdx + 2
              const skipWs = () => { while (q < before.length && isWsFast(before[q]!)) q++ }
              const scanBalanced = (open: string, close: string): boolean => {
                let dd = 0
                let ss: '' | "'" | '"' | '`' = ''
                for (; q < before.length; q++) {
                  const ch = before[q]!
                  if (ss) {
                    if (ch === '\\') q++
                    else if (ch === ss) ss = ''
                    continue
                  }
                  if (ch === "'" || ch === '"' || ch === '`') { ss = ch; continue }
                  if (ch === open) dd++
                  else if (ch === close) { dd--; if (dd === 0) { q++; return true } }
                }
                return false
              }
              skipWs()
              let okRoot = false
              if (before[q] === '(') okRoot = scanBalanced('(', ')')
              else if ((c=>isAlphaFast(c)||c==='_'||c==='$')(before[q] ?? '')) {
                while (q < before.length && isWordFast(before[q]!)) q++
                okRoot = true
              }
              while (okRoot) {
                skipWs()
                if (before[q] === '(') { if (!scanBalanced('(', ')')) { okRoot = false; break } }
                else if (before[q] === '[') { if (!scanBalanced('[', ']')) { okRoot = false; break } }
                else if (before[q] === '?' && before[q + 1] === '.') {
                  q += 2
                  if ((c=>isAlphaFast(c)||c==='_'||c==='$')(before[q] ?? '')) { while (q < before.length && isWordFast(before[q]!)) q++ }
                } else if (before[q] === '.') {
                  q++
                  if ((c=>isAlphaFast(c)||c==='_'||c==='$')(before[q] ?? '')) { while (q < before.length && isWordFast(before[q]!)) q++ }
                  else { okRoot = false; break }
                } else if (before[q] === '!') q++
                else break
              }
              skipWs()
              if (okRoot && q >= before.length) prefixOp = before.slice(opIdx, opIdx + 2)
            }
          }
          if (!opMatch && !prefixOp) continue
          const key = text.slice(i + 1, j).trim().replace(/\s+/g, ' ')
          // 根形态：[ 前的标识符链/成员/调用/括号
          const beforeText = text.slice(Math.max(0, i - 60), i)
          const rootMatch = /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\?\.[A-Za-z_$][\w$]*)*)\s*$/.exec(beforeText)
          const rootName = rootMatch ? rootMatch[1]! : ')'
          // else/do 语句首解构与无根同待遇：纯标识符解构豁免、成员写照常命中
          const effRoot = rootName === 'else' || rootName === 'do' ? ')' : rootName
          if (exempt(key, effRoot)) continue
          // 交换解构 [a[i], a[j]] = …：每个目标内键本身可豁免才跳过（成员写不被掩盖）
          if (effRoot === ')') {
            const sides = key.split(/\s*,\s*/)
            const swapOk = sides.length >= 2 && sides.every((s) => {
              const m2 = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\[(.+)\]$/.exec(s)
              return m2 ? exempt(m2[1]!.trim(), ')') : false
            })
            if (swapOk) continue
          }
          if (rootName === 'const' || rootName === 'let' || rootName === 'var') continue // 解构声明
          if (rootName === ')' && key === 'number') continue // 类型索引 X["y"][number] =
          const op = prefixOp ?? opMatch![1] ?? opMatch![0]!
          const id = rootName === ')' ? `${tag}:${rel} :: )[ ${key} ] ${op}` : `${tag}:${rel} :: ${rootName}[${key}] ${op}`
          if (!ALLOW.has(id)) hits.push(id)
        }
        for (const m of text.matchAll(/Reflect\s*\.\s*set\s*\(|Reflect\s*\[\s*['"]set['"]\s*\]\s*\(/g)) {
          const id = `${tag}:${rel} :: Reflect.set(`
          if (!ALLOW.has(id)) hits.push(id)
        }
        for (const m of text.matchAll(/Object\s*\.\s*assign\s*\(|Object\s*\[\s*['"]assign['"]\s*\]\s*\(/g)) {
          // 调用点指纹：assign 后配平到闭合括号（归一化 Object.assign 形态）
          let depth = 0
          let j = m.index!
          for (; j < text.length; j++) {
            if (text[j] === '(') depth++
            else if (text[j] === ')') { depth--; if (depth === 0) break }
          }
          const callText = text.slice(m.index!, j + 1).replace(/\s+/g, ' ').replace(/^Object\s*\.\s*assign/, 'Object.assign').replace(/^Object\s*\[\s*['"]assign['"]\s*\]/, 'Object.assign')
          const id = `${tag}:${rel} :: ${callText}`
          if (!ALLOW.has(id)) hits.push(id)
        }
      }
    }
    expect(hits).toEqual([])
  })

  it('行为：向量时钟对 constructor peer 不误判 EQUAL', async () => {
    const { compareVectorClocks } = await import('../src/lib/crdt-sync')
    // 远端时钟含 constructor:5 时本机缺该键：旧裸读拿到 Object 函数参与比较误判 EQUAL
    expect(compareVectorClocks({}, { constructor: 5 })).toBe('LESS')
    expect(compareVectorClocks({ constructor: 5 }, {})).toBe('GREATER')
  })

  it('行为：智能调优对 constructor 分类零分折叠且原型访问统计不污染分数', async () => {
    const { computeSmartAutoTune } = await import('../src/lib/modular/diy-presets')
    const cats = [
      ...Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, title: `类${i}`, items: [{ id: `s${i}` }] })),
      { id: 'constructor', title: '构造器类', items: [] },
    ] as never
    const sites = [{ id: 'constructor', title: '构造器站' }] as never
    const result = computeSmartAutoTune(sites, cats, {}, [])
    // 旧裸读 (catScores[id] || 0) 对 constructor 拿到 Object 函数不折叠；新 hasOwn 零分折叠
    expect(result.collapsedCategoryIds).toContain('constructor')
    // visitStats 原型键不得把 Object 函数当统计（旧写法分数变 NaN 排序污染）
    expect(result.speedDialPinnedIds).toContain('constructor')
  })

  it('行为：自适应排序对原型 id 站点不 NaN 且按权重排序', async () => {
    const { computeAdaptiveSiteRanking } = await import('../src/lib/modular/diy-presets')
    const items = [
      { id: 'constructor', weight: 1 },
      { id: 'normal', weight: 10 },
      { id: '__proto__', weight: 5 },
    ] as never
    const ranked = computeAdaptiveSiteRanking(items, { now: 1000, visitStats: {} })
    // 旧裸读 visitStats[item.id] 对原型 id 拿到原型函数/Object.prototype，
    // stat.count 为 undefined 致分数 NaN、排序停在输入序（constructor 误居首）
    expect(ranked.map((r: { id: string }) => r.id)).toEqual(['normal', '__proto__', 'constructor'])
  })

  it('行为：子分类路由对 constructor 子分类标题不崩且不产幻影关键词', async () => {
    const { routeVideoToSubcategory } = await import('../src/lib/video-subcategory-router')
    // 子分类标题为 constructor 时旧裸读词典拿到 Object 函数参与迭代抛错；
    // 新 hasOwn+Array.isArray 只按标题词元计分（15 分），无幻影词典命中
    const subs = [
      { id: 's1', title: 'constructor', items: [] },
      { id: 's2', title: '编程', items: [] },
    ] as never
    const result = routeVideoToSubcategory({ title: 'constructor 详解' }, subs)
    expect(result.targetSub.title).toBe('constructor')
    expect(result.score).toBe(15)
    expect(result.matchedKeywords).toEqual(['constructor'])
  })


  it('行为：天气内置城市对 constructor 键如实不存在（页面层同口径）', async () => {
    const { resolveCityKey, builtinCityPreference } = await import('../src/lib/modular/weather')
    expect(resolveCityKey('constructor').unknown).toBe(true)
    expect(resolveCityKey('__proto__').unknown).toBe(true)
    // 页面层 builtinCityPreference 与 lib 同一实现：原型名键返回 null，不构造伪偏好
    expect(builtinCityPreference('constructor')).toBeNull()
    expect(builtinCityPreference('__proto__')).toBeNull()
    expect(builtinCityPreference('shanghai')?.id).toBe('shanghai')
  })

  it('行为：站点平台标签对 constructor 值如实保留不崩', async () => {
    const { platformLabelsOf, buildSuitabilityLine } = await import('../src/lib/site-decision')
    const labels = platformLabelsOf({ platform: ['constructor', 'web'] })
    expect(labels).toEqual(['constructor', 'Web 网页端'])
    expect(() => buildSuitabilityLine({ tags: [], categoryTitle: null, platformLabels: labels })).not.toThrow()
  })


  it('行为：SEO 关键词对 constructor 平台类型不崩', async () => {
    const { extractVideoSeoKeywords } = await import('../src/lib/video-seo')
    const keywords = extractVideoSeoKeywords({ title: 'React 教程', videoConfig: { type: 'constructor' } } as never, '前端')
    expect(keywords.join(' ')).not.toMatch(/function/)
  })

  it('行为：搜索分词对 constructor 词元不崩', async () => {
    const { tokenizeText } = await import('../src/lib/video-search-index')
    expect(() => tokenizeText('JavaScript constructor 详解')).not.toThrow()
  })

  it('行为：分面标签对 constructor 键如实回退', async () => {
    const { describeSelectedFacets, relaxedPricingNotice } = await import('../src/lib/search-page')
    const chips = describeSelectedFacets({ constructor: ['free'], pricing: ['constructor'] })
    expect(chips[0]!.keyLabel).toBe('constructor')
    expect(chips[1]!.valueLabel).toBe('constructor')
    expect(relaxedPricingNotice({ pricing: ['__proto__'] })).toContain('__proto__')
  })


  it('行为：概念图对 __proto__/constructor 节点不崩、未知目标如实 not-found', async () => {
    const { buildConceptGraphFromVideos, findShortestLearningPath } = await import('../src/lib/video-concept-graph-navigator')
    const data = {
      navigationItems: [
        { id: '__proto__', title: '原型类', items: [{ id: 'v1', title: '课一' }] },
        { id: 'constructor', title: '构造类', items: [] },
        { id: 'a', title: '甲类', items: [{ id: 'v2', title: '课二' }] },
      ],
    } as never
    const topology = buildConceptGraphFromVideos(data)
    expect(Object.hasOwn(topology.adjacencyMap, '__proto__')).toBe(true)
    expect(findShortestLearningPath(topology, 'constructor', 'a').found).toBe(false)
    expect(findShortestLearningPath(topology, 'a', '__proto__').found).toBe(false)
    expect(findShortestLearningPath(topology, 'ghost', 'ghost').found).toBe(false)
    expect(topology.nodes.find((n) => n.id === 'constructor')?.degreeCentrality).toBe(0)
  })

  it('行为：单分类/零站点 normalizedEntropy 为 0 不报完美均匀', async () => {
    const { evaluateLayoutErgonomics } = await import('../src/lib/modular/diy-presets')
    expect(evaluateLayoutErgonomics([{ id: 'c1', title: '单类', items: [{ id: 's1' }] }] as never).normalizedEntropy).toBe(0)
    expect(evaluateLayoutErgonomics([] as never).normalizedEntropy).toBe(0)
  })

  it('行为：derivePinnedSites 对 __proto__ 分类不崩且保留 own 属性', async () => {
    const { derivePinnedSites } = await import('../src/lib/modular/user-scenes')
    const index = new Map([['site-1', { categoryId: '__proto__' } as never], ['site-2', { categoryId: '__proto__' } as never]])
    const result = derivePinnedSites(['site-1', 'site-2'], index)
    expect(Object.hasOwn(result.byCategory, '__proto__')).toBe(true)
    expect(result.byCategory['__proto__']).toEqual(['site-1', 'site-2'])
    expect(Object.getPrototypeOf(result.byCategory)).toBe(Object.prototype)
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

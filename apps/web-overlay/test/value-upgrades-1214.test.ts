/**
 * 全站高价值痛点升级回归测试（2026-12-14：P0-A / P0-B / P0-C / P1-A / P1-B）。
 *
 * 行为单测 + 源码接线守卫：
 *   1. P0-B：客户端 4 维避坑决策推导、筛选过滤与精简微标；首页避坑快筛条与卡片微标接线；
 *   2. P0-C：自然语言平替意图识别（Cursor 平替 / 替代 Notion / Midjourney alternatives）、Spotlight 平替直达条、速览弹窗 VS 横评与三态真相反馈；
 *   3. P1-A：工具↔视频高精度词边界匹配（不误伤）、Obsidian/Notion 带时间戳回链格式化、双向 UI 接线；
 *   4. P1-B：/import 失效书签一键找平替救场与导入后扩展留存引导。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  compactDecisionBadge,
  deriveSiteDecision,
  EMPTY_DECISION_FILTERS,
  matchesDecisionFilters,
} from "../src/lib/site-decision-badges";
import {
  detectDiscoveryIntent,
  resolveSimilarModeInput,
} from "../src/lib/search-discovery-intent";
import {
  extractVideoToolQuery,
  formatNotesForObsidianMarkdown,
  matchVideosForTool,
} from "../src/lib/tool-video-linker";

const HERE = dirname(fileURLToPath(import.meta.url));
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.includes("web-overlay") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8").replace(/\r\n/g, "\n");
}

describe("P0-B：4 维避坑决策推导与首页快筛", () => {
  it("准确推导国内直连、开源免费、免登录与原生中文，并识别海外受限域名", () => {
    const deepseek = deriveSiteDecision({
      title: "DeepSeek",
      href: "https://www.deepseek.com",
      description: "国产开源大模型，免费使用，国内直连",
      tags: ["开源", "大模型"],
      health: { ok: true, httpStatus: 200 },
    });
    expect(deepseek.cnDirect).toBe(true);
    expect(deepseek.isOpenSource).toBe(true);
    expect(deepseek.freeOrOpen).toBe(true);
    expect(deepseek.zhNative).toBe(true);
    expect(compactDecisionBadge(
      { title: "DeepSeek", href: "https://www.deepseek.com", description: "国产开源大模型", tags: ["开源"], health: { ok: true } },
    )?.label).toBe("开源·直连");

    const chatgpt = deriveSiteDecision({
      title: "ChatGPT",
      href: "https://chatgpt.com",
      description: "OpenAI AI assistant",
      tags: ["AI"],
      health: { ok: false },
    });
    expect(chatgpt.cnDirect).toBe(false);
    expect(compactDecisionBadge({ title: "ChatGPT", href: "https://chatgpt.com", description: "OpenAI", tags: [], health: { ok: false } })?.label).toBe("需海外");
  });

  it("matchesDecisionFilters 支持四维组合过滤", () => {
    const tool = {
      title: "JSON 格式化",
      href: "https://tool.cn/json",
      description: "免费在线 JSON 格式化工具，免登录即开即用",
      tags: ["免登录", "免费"],
      health: { ok: true },
    };
    expect(matchesDecisionFilters(tool, EMPTY_DECISION_FILTERS)).toBe(true);
    expect(matchesDecisionFilters(tool, { cnDirect: true, freeOrOpen: true, noLogin: true, zhNative: true })).toBe(true);
    expect(
      matchesDecisionFilters(
        { title: "Paid SaaS", href: "https://openai.com", description: "付费企业版", tags: [], health: { ok: false } },
        { ...EMPTY_DECISION_FILTERS, cnDirect: true },
      ),
    ).toBe(false);
  });

  it("首页避坑快筛已收敛为极简下拉（零独立横条占屏），卡片已接线决策微标", () => {
    const home = overlaySource("src/components/navigation-content.tsx");
    expect(home).not.toContain('data-testid="home-decision-filter-bar"');
    expect(home).toContain("useHomeDecisionFilters");
    expect(home).toContain("decisionFilters={decisionFilters}");
    const dropdown = overlaySource("src/components/home-filter-dropdown.tsx");
    expect(dropdown).toContain('data-testid="home-filter-dropdown-trigger"');
    const card = overlaySource("src/components/navigation-card.tsx");
    expect(card).toContain('data-testid="card-decision-badge"');
    const sec = overlaySource("src/components/navigation-category-section.tsx");
    expect(sec).toContain("matchesDecisionFilters");
  });
});

describe("P0-C：自然语言平替意图、VS 横评与真相轻投票", () => {
  it("识别中英文自然语言平替句式并剥离修饰词", () => {
    expect(resolveSimilarModeInput("Cursor 平替")).toEqual({ similarMode: true, query: "Cursor" });
    expect(resolveSimilarModeInput("Midjourney 免费平替")).toEqual({ similarMode: true, query: "Midjourney" });
    expect(resolveSimilarModeInput("Notion 开源替代")).toEqual({ similarMode: true, query: "Notion" });
    expect(resolveSimilarModeInput("替代 Figma")).toEqual({ similarMode: true, query: "Figma" });
    expect(resolveSimilarModeInput("ChatGPT alternatives")).toEqual({ similarMode: true, query: "ChatGPT" });
    expect(detectDiscoveryIntent("Cursor 免费平替")).toBe("similar");
    expect(detectDiscoveryIntent("perplexity.ai")).toBe("similar");
  });

  it("Spotlight 与 SitePeekDialog 已接线平替直达、VS 对比与三态投票", () => {
    // main 拆分架构：壳 + 控制器 + 呈现层合并读取（断言语义不变）
    const spotlight = ["src/components/search/spotlight-modal.tsx","src/hooks/use-spotlight-controller.ts","src/components/search/spotlight-presentation.tsx"].map((rel) => overlaySource(rel)).join("\n");
    expect(spotlight).toContain('data-testid="spotlight-similar-intent-banner"');
    const peek = overlaySource("src/components/site-peek-dialog.tsx");
    expect(peek).toContain('data-testid="alt-vs-compare-link"');
    expect(peek).toContain('data-testid="site-truth-votes"');
    expect(peek).toContain("/compare?ids=");
  });
});

describe("P1-A：工具↔视频高精度双向联动与 Obsidian 回链导出", () => {
  it("精确词边界匹配相关教程，过滤泛词且不误伤子串", () => {
    const videos = [
      { id: "v1", title: "Cursor 实战上手教程：从零开发全栈项目", durationSec: 1800 },
      { id: "v2", title: "Google Cloud 架构设计详解", durationSec: 2400 },
      { id: "v3", title: "Docker 与 Kubernetes 容器化部署指南", durationSec: 3600 },
    ];
    const cursorHits = matchVideosForTool({ title: "Cursor", href: "https://cursor.com" }, videos, 3);
    expect(cursorHits.map((v) => v.id)).toEqual(["v1"]);

    // 边界回归：Go 不得误匹配 Google
    const goHits = matchVideosForTool({ title: "Go", href: "https://go.dev" }, videos, 3);
    expect(goHits).toEqual([]);

    expect(extractVideoToolQuery({ title: "n8n 与 DeepSeek 搭建自动化工作流", tags: ["AI", "Workflow"] })).toContain("n8n");
  });

  it("formatNotesForObsidianMarkdown 生成标准带时间戳回链 Markdown", () => {
    const md = formatNotesForObsidianMarkdown({
      videoId: "vid_123",
      videoTitle: "DeepSeek 本地部署",
      origin: "https://58q8.com",
      notes: [
        { timeSec: 125, userNote: "使用 Ollama 拉取模型", codeSnippet: "ollama run deepseek-r1" },
      ],
    });
    expect(md).toContain("# DeepSeek 本地部署");
    expect(md).toContain("[2:05](https://58q8.com/videos/player?id=vid_123&t=125)");
    expect(md).toContain("ollama run deepseek-r1");
  });

  it("速览弹窗与视频播放器已双向接线", () => {
    const peek = overlaySource("src/components/site-peek-dialog.tsx");
    expect(peek).toContain('data-testid="peek-linked-videos"');
    const player = overlaySource("src/components/video-player-page.tsx");
    expect(player).toContain('data-testid="video-linked-tools"');
    const side = overlaySource("src/components/video-player-side-panel.tsx");
    expect(side).toContain('data-testid="copy-obsidian-notes-btn"');
  });
});

describe("P1-B：/import 失效书签一键平替救场与扩展引导", () => {
  it("失效书签行提供找可用平替直达，导入完成后引导安装新标签页扩展", () => {
    const imp = overlaySource("src/components/bookmark-importer.tsx");
    expect(imp).toContain('data-testid="import-dead-alt-rescue"');
    expect(imp).toContain("找可用平替 →");
    const summary = overlaySource("src/components/bookmark-importer-summary.tsx");
    expect(summary).toContain('data-testid="import-summary-extension-cta"');
    expect(summary).toContain('href="/extension"');
  });
});

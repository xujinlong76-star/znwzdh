/**
 * /videos/player 体验减负与信息架构收敛守卫（2026-12-14）。
 *
 * 守住四项高优体验改造不被回退：
 *   1. 控制条减负：唯一主 CTA（AI 学习）+ 合并「画质与线路」+ 折叠「更多工具」，移除前台暴露的「SEO 收录页」。
 *   2. 右侧栏 4 主 Tab 收敛：grid-cols-4 消除 300px 侧栏横向截断，二级视图仍保留全部功能入口。
 *   3. 目录升级：2265+ 课程支持即时搜索、单集时长展示与观看进度状态。
 *   4. 信任资产与字幕重设计：浅色协调字幕卡 + 一键摘录笔记、移除播放器下方常驻无译文噪音、
 *      多 P 合集区分本集时长与合集总时长、简介支持展开全文、弱化原站外跳、去除顶栏模糊「估算分」。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.includes("web-overlay") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8").replace(/\r\n/g, "\n");
}

describe("/videos/player 信息架构收敛与体验升级", () => {
  it("控制条收敛为 1 主 CTA + 合并画质与线路 + 更多工具折叠，前台不再暴露 SEO 收录页", () => {
    const bar = overlaySource("src/components/video-player-control-bar.tsx");
    expect(bar).toContain('data-testid="video-primary-ai-cta"');
    expect(bar).toContain('data-testid="video-source-menu-trigger"');
    expect(bar).toContain('data-testid="video-more-tools-trigger"');
    expect(bar).toContain("画质与线路");
    expect(bar).toContain("更多工具");
    expect(bar).not.toContain("SEO 收录页");
  });

  it("B 站高清播放器顶部栏收敛为统一「画质与线路」面板，不直接暴露底层解析商名", () => {
    const hd = overlaySource("src/components/video-bilibili-hd-player.tsx");
    expect(hd).toContain("<span>画质与线路</span>");
    expect(hd).not.toContain("<span>一键换源</span>");
    expect(hd).not.toContain("免登录高清");
  });

  it("右侧栏收敛为 4 个等宽主 Tab（目录 / 大纲 / 笔记 / 逐字稿），无横向截断", () => {
    const panel = overlaySource("src/components/video-player-side-panel.tsx");
    expect(panel).toContain('data-testid="video-side-primary-tabs"');
    expect(panel).toContain("grid-cols-4");
    expect(panel).not.toContain("w-full overflow-x-auto");
    expect(panel).toContain("全部课程");
    expect(panel).toContain("观看历史");
  });

  it("播放列表目录支持即时检索、单集时长展示与观看进度追踪", () => {
    const tree = overlaySource("src/components/video-playlist-tree.tsx");
    expect(tree).toContain('data-testid="playlist-search-input"');
    expect(tree).toContain("formatDuration(duration)");
    expect(tree).toContain("progressMap");
    expect(tree).toContain("scrollIntoView");
    const route = overlaySource("src/app/api/videos/route.ts");
    expect(route).toContain("durationSec");
  });

  it("字幕卡片改为浅色协调样式并支持一键摘录笔记，播放器下方不再常驻无译文噪音", () => {
    const sub = overlaySource("src/components/video-karaoke-subtitles.tsx");
    expect(sub).toContain('data-testid="video-subtitle-card"');
    expect(sub).toContain('data-testid="subtitle-quote-note-btn"');
    expect(sub).not.toContain("bg-zinc-950/85");
    const page = overlaySource("src/components/video-player-page.tsx");
    expect(page).not.toContain("该视频暂无译文字幕，双语模式仅显示原文");
    expect(page).toContain("onQuoteToNote");
  });

  it("信任资产修复：区分本集与合集时长、支持简介展开全文、弱化原站外跳、顶栏去除估算分", () => {
    const page = overlaySource("src/components/video-player-page.tsx");
    expect(page).toContain("本集时长:");
    expect(page).toContain("合集总时长:");
    expect(page).toContain('data-testid="video-desc-toggle"');
    expect(page).not.toContain("打开 SEO 收录详情页");
    expect(page).not.toContain("在原站打开 →");
    const sentinel = overlaySource("src/components/video-network-sentinel.tsx");
    expect(sentinel).not.toContain("（估算）");
  });
});

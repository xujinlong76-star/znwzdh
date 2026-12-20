/**
 * /videos 播放器 unavailable 守卫（2026-12-18 人工测试 P1）。
 *
 * 根因链（公网只读复现 + 代码定位）：
 *   1. 默认首条是 YouTube 视频，播放器走 IFrame API（动态插入
 *      https://www.youtube.com/iframe_api 脚本），但 CSP script-src
 *      只放行 self/nonce/GA——脚本被 CSP 拦下，播放器恒 unavailable。
 *      script-src 必须含精确域名 https://www.youtube.com（两档同源）。
 *   2. YouTube API 脚本在不可达网络下会挂起不报错：loadYoutubeApi
 *      必须有超时落到明确错误态（去原站/重试），不许黑框无限等。
 *   3. 播放列表 /api/videos?view=index 拉取无超时：请求挂起时
 *      「正在加载播放列表…」永不结束。首拉与重试都必须带超时信号，
 *      超时进既有错误态（重试按钮）。
 *   4. 标题空：generateMetadata 直接用 initialVideo.title（空串即空
 *      标题），且与正文各读一次目录可不一致。getData 须请求内
 *      cache 合并，标题须 trim 后回退「视频播放器」；正文 h1 同样回退。
 *   5. /videos 搜索框遮挡（排版）：sticky 搜索顶栏层级须高于内容
 *      卡片层（z-40），搜索容器 min-w-0 防右侧按钮挤压遮挡输入框。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildCspDirectives } from "@/lib/csp-policy";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.includes("web-overlay") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8").replace(/\r\n/g, "\n");
}

describe("videos 播放器 unavailable 修复", () => {
  it("CSP script-src 两档都放行 YouTube IFrame API 精确域名", () => {
    for (const csp of [buildCspDirectives(), buildCspDirectives("nonce-x")]) {
      const scriptSrc = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src")) ?? "";
      expect(scriptSrc).toContain("https://www.youtube.com");
      expect(scriptSrc).not.toMatch(/(^|\s)https:(\s|$)/);
    }
    // 构建期 next.config.js 与 csp-policy 逐字同源，同样必须含该域名
    expect(overlaySource("next.config.js")).toContain("https://www.youtube.com");
  });

  it("YouTube API 加载有超时落错误态，不无限黑框", () => {
    const src = overlaySource("src/components/youtube-embed-player.tsx");
    expect(src).toContain("API_LOAD_TIMEOUT_MS");
    expect(src).toContain("setTimeout");
    expect(src).toMatch(/apiPromise = null/);
  });

  it("播放列表首拉与重试都带超时信号，加载必结束", () => {
    const src = overlaySource("src/components/video-player-page.tsx");
    expect(src).toContain("PLAYLIST_FETCH_TIMEOUT_MS");
    // 首拉 + 两处重试（侧栏/移动端）共 3 处 fetch 都带 signal
    const fetches = src.match(/fetch\('\/api\/videos\?view=index'[^)]*\)/g) ?? [];
    expect(fetches.length).toBeGreaterThanOrEqual(3);
    for (const f of fetches) expect(f).toContain("signal");
  });

  it("播放器标题不为空：元数据与正文 trim 回退、getData 请求内合并", () => {
    const route = overlaySource("src/app/videos/player/page.tsx");
    expect(route).toContain("cache(async () =>");
    expect(route).toMatch(/initialVideo\?\.title\?\.trim\(\)/);
    const page = overlaySource("src/components/video-player-page.tsx");
    expect(page).toMatch(/selectedVideo\.title\?\.trim\(\) \|\| '未命名视频'/);
  });

  it("/videos 搜索顶栏层级与防挤压", () => {
    const content = overlaySource("src/components/video-content.tsx");
    expect(content).toContain("sticky top-0 bg-background/80 backdrop-blur-md z-40");
    expect(content).toContain("min-w-0 flex-1 max-w-xl");
  });
});

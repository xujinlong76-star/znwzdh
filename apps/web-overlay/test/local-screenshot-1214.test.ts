/**
 * 本机自动截图与 IndexedDB 零上传存储回归测试（2026-12-14）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildClientScreenshotCandidates,
  normalizeScreenshotUrlKey,
} from "../src/lib/local-screenshot-cache";

const HERE = dirname(fileURLToPath(import.meta.url));
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.includes("web-overlay") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8").replace(/\r\n/g, "\n");
}

describe("本机截图缓存键与隐私安全校验", () => {
  it("公网 URL 归一化一致，并生成客户端直出候选列表", () => {
    expect(normalizeScreenshotUrlKey("https://www.youtube.com/")).toBe("https://youtube.com");
    expect(normalizeScreenshotUrlKey("https://YOUTUBE.COM")).toBe("https://youtube.com");
    const cands = buildClientScreenshotCandidates("https://www.youtube.com/");
    expect(cands.length).toBeGreaterThanOrEqual(1);
    expect(cands[0]).toContain("https://image.thum.io/");
  });

  it("严格拒绝内网地址、localhost 与非 http(s) 协议（防内网地址外泄）", () => {
    const blocked = [
      "http://localhost:3000/admin",
      "http://127.0.0.1:8787/",
      "http://192.168.1.1/router",
      "http://10.0.0.8/internal",
      "http://172.16.0.5/",
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "https://user:pass@example.com",
    ];
    for (const u of blocked) {
      expect(normalizeScreenshotUrlKey(u), `${u} 应被拒绝`).toBeNull();
      expect(buildClientScreenshotCandidates(u)).toEqual([]);
    }
  });
});

describe("SiteScreenshot：零上传本机自动截图与守卫", () => {
  it("绝不调用任何后端上传接口，截图仅存本机 IndexedDB", () => {
    const cacheSrc = overlaySource("src/lib/local-screenshot-cache.ts");
    const compSrc = overlaySource("src/components/site-screenshot.tsx");
    expect(cacheSrc).toContain("indexedDB");
    expect(cacheSrc).not.toContain("/api/");
    expect(cacheSrc).not.toContain("fetch(");
    expect(compSrc).not.toContain("fetch(");
    expect(compSrc).not.toContain("/api/hub/assets");
    expect(compSrc).toContain('data-testid="local-screenshot-badge"');
    expect(compSrc).toContain("仅存本机");
    expect(compSrc).toContain("saveLocalScreenshot");
    expect(compSrc).toContain("deleteLocalScreenshot");
  });
});

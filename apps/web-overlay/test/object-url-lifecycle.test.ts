/**
 * Object URL 必须有人 revoke，否则 blob 一直占内存到页面关闭。
 *
 * 2026-12-23 全仓扫描：src 下 33 个文件用 createObjectURL，31 个成对
 * revoke，2 处漏网——
 *   - video-clip-maker-dialog：每次导出建 blobUrl 存入从不读取的死
 *     state、永不 revoke，重复导出持续泄漏；
 *   - admin favicon 下载页：重复获取直接覆盖 faviconUrl 不 revoke
 *     旧 blob、卸载不清理，且 domain 参数未 encodeURIComponent。
 *
 * 这里守三件事：
 *   1. src 下每个 createObjectURL 的文件都必须有 revokeObjectURL
 *      （唯一例外 video-clip-exporter：它把 blobUrl 返回给调用方，
 *      所有权转移，调用方 dialog 必须 revoke——第 2 条锁死）；
 *   2. 剪辑弹窗 click 后 revoke pkg.blobUrl，且不再有死 state；
 *   3. favicon 页替换/卸载都 revoke，domain 经 encodeURIComponent。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, "/");
    return s.includes("/web-overlay/") || s.endsWith("/web-overlay");
  };
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

const ROOT = overlayRoot();

function overlaySource(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

function listSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) listSources(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(relative(ROOT, full).replace(/\\/g, "/"));
  }
  return out;
}

/** 剥掉注释但保留行列位置：注释里正当提到 createObjectURL 不算使用。 */
function stripComments(source: string): string {
  const noBlock = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  return noBlock
    .split(/\r?\n/)
    .map((line) => (line.trim().startsWith("//") ? " ".repeat(line.length) : line))
    .join("\n");
}

// 所有权转移型：create 后把 blobUrl 返回给调用方，由调用方 revoke。
const OWNERSHIP_TRANSFER = new Set(["src/lib/video-clip-exporter.ts"]);

describe("全仓：createObjectURL 必须成对 revokeObjectURL", () => {
  const files = listSources(join(ROOT, "src"));
  const creators = files.filter((rel) =>
    /createObjectURL\s*\(/.test(stripComments(overlaySource(rel))),
  );

  it("扫描确实看到了大量 createObjectURL 文件（否则空数组会假装通过）", () => {
    expect(creators.length).toBeGreaterThanOrEqual(20);
  });

  it("没有只建不 revoke 的文件（所有权转移的除外）", () => {
    const leaks = creators.filter(
      (rel) =>
        !OWNERSHIP_TRANSFER.has(rel) &&
        !/revokeObjectURL\s*\(/.test(stripComments(overlaySource(rel))),
    );
    expect(
      leaks,
      "这些文件建了 Object URL 却从不 revoke，blob 会泄漏到页面关闭：\n" + leaks.join("\n"),
    ).toEqual([]);
  });

  it("所有权转移白名单没有过期（仍在 create 且仍返回 blobUrl）", () => {
    for (const rel of OWNERSHIP_TRANSFER) {
      const code = stripComments(overlaySource(rel));
      expect(code).toMatch(/createObjectURL\s*\(/);
      expect(code).toContain("blobUrl,");
    }
  });
});

describe("两处漏网已收口", () => {
  it("剪辑弹窗 click 后 revoke，且死 state 已删", () => {
    const code = stripComments(
      overlaySource("src/components/video-clip-maker-dialog.tsx"),
    );
    expect(code).toContain("URL.revokeObjectURL(pkg.blobUrl)");
    expect(code).not.toContain("setDownloadUrl");
  });

  it("favicon 下载页替换/卸载都 revoke，domain 已编码", () => {
    const code = stripComments(
      overlaySource("src/app/admin/resources/download/page.tsx"),
    );
    expect(code).toContain("encodeURIComponent(url.trim())");
    expect(code).not.toContain("domain=${url}");
    // 替换旧 blob + 卸载清理各一处
    expect((code.match(/revokeObjectURL\(/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(code).toContain("faviconBlobRef");
  });
});

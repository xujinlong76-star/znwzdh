/**
 * 验证 overlay -> web 镜像生成器的合并、幂等、mtime 与漂移自愈语义。
 *
 * 使用小型合成目录，避免在 Windows 上反复复制 2000+ 真实文件把单测拖到分钟级；
 * 真实 overlay 的完整性由 check:overlay / check:generated 负责。
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateMirror, STALE_MIRROR_FILES } from "../generate-web-mirror.mjs";
import { diffOverlay } from "../lib/overlay-drift.mjs";

let root;
let overlay;
let web;

function write(path, content) {
  const target = join(root, path);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, content, "utf8");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "navhub-mirror-"));
  overlay = join(root, "overlay");
  web = join(root, "web");
  write("overlay/src/a.ts", "export const a = 1\n");
  write("overlay/src/nested/b.ts", "export const b = 2\n");
  write("overlay/public/asset.txt", "asset\n");
  write("overlay/node_modules/pkg/index.js", "must not be mirrored\n");
  write("web/upstream-only.txt", "keep me\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("generate-web-mirror", () => {
  it("produces a web mirror byte-identical to overlay and skips excluded paths", () => {
    const { errors } = generateMirror({ source: overlay, target: web });
    const { missing, drifted } = diffOverlay({ overlayDir: overlay, targetDir: web });
    expect(errors).toEqual([]);
    expect(missing).toEqual([]);
    expect(drifted).toEqual([]);
    expect(existsSync(join(web, "node_modules", "pkg", "index.js"))).toBe(false);
  });

  it("is idempotent: running twice yields no diff and no writes", () => {
    generateMirror({ source: overlay, target: web });
    const second = generateMirror({ source: overlay, target: web });
    expect(second.errors).toEqual([]);
    expect(second.copied).toBe(0);
    expect(diffOverlay({ overlayDir: overlay, targetDir: web })).toMatchObject({ missing: [], drifted: [] });
  });

  it("second run writes nothing and leaves mtimes untouched", () => {
    generateMirror({ source: overlay, target: web });
    const files = ["src/a.ts", "src/nested/b.ts", "public/asset.txt"];
    const before = new Map(files.map((rel) => [rel, statSync(join(web, rel)).mtimeMs]));
    const second = generateMirror({ source: overlay, target: web });
    expect(second.errors).toEqual([]);
    expect(second.copied).toBe(0);
    expect(second.unchanged).toBe(before.size);
    for (const [rel, mtime] of before) {
      expect(statSync(join(web, rel)).mtimeMs).toBe(mtime);
    }
  });

  it("self-heals forward drift in the web mirror", () => {
    generateMirror({ source: overlay, target: web });
    write("web/src/a.ts", "DRIFTED\n");
    expect(diffOverlay({ overlayDir: overlay, targetDir: web }).drifted.length).toBeGreaterThan(0);
    const { copied, errors } = generateMirror({ source: overlay, target: web });
    expect(copied).toBe(1);
    expect(errors).toEqual([]);
    expect(diffOverlay({ overlayDir: overlay, targetDir: web })).toMatchObject({ missing: [], drifted: [] });
  });

  it("does not delete upstream-base files that are absent from overlay", () => {
    const { errors } = generateMirror({ source: overlay, target: web });
    expect(errors).toEqual([]);
    expect(existsSync(join(web, "upstream-only.txt"))).toBe(true);
    expect(diffOverlay({ overlayDir: overlay, targetDir: web })).toMatchObject({ missing: [], drifted: [] });
  });

  it("deletes allow-listed stale mirror files and reports them (W3-02/W3-03/W3-04)", () => {
    for (const rel of STALE_MIRROR_FILES) write(join("web", rel), "stale residue\n");
    const { deleted, errors } = generateMirror({ source: overlay, target: web });
    expect(errors).toEqual([]);
    expect(deleted).toBe(STALE_MIRROR_FILES.length);
    for (const rel of STALE_MIRROR_FILES) expect(existsSync(join(web, rel))).toBe(false);
    // 清单外的上游底座文件不受影响
    expect(existsSync(join(web, "upstream-only.txt"))).toBe(true);
    // 第二次运行无残留可删，幂等
    expect(generateMirror({ source: overlay, target: web }).deleted).toBe(0);
  });

  it("does not delete a stale-listed path that overlay adopted", () => {
    const rel = "src/app/api/site-config/route.ts";
    expect(STALE_MIRROR_FILES).toContain(rel);
    write(join("overlay", rel), "adopted by overlay\n");
    write(join("web", rel), "old residue\n");
    const { deleted, errors } = generateMirror({ source: overlay, target: web });
    expect(errors).toEqual([]);
    expect(deleted).toBe(0);
    expect(existsSync(join(web, rel))).toBe(true);
  });

  it("prunes parent dirs left empty by stale deletion", () => {
    write("web/src/app/api/site-config/route.ts", "stale residue\n");
    const { deleted } = generateMirror({ source: overlay, target: web });
    expect(deleted).toBe(1);
    expect(existsSync(join(web, "src/app/api/site-config"))).toBe(false);
    expect(existsSync(join(web, "src/app"))).toBe(false);
    // 非空的上级目录保留
    expect(existsSync(join(web, "src/a.ts"))).toBe(true);
  });
});

/**
 * 静态预压缩守卫（2026-12-16 容量专项）。
 *
 * 服务器 nginx 无 Brotli 模块、gzip_comp_level 4，每请求现压
 * JS/CSS 吃 2 核 CPU。预压缩 .gz（level 9）+ gzip_static 直出，
 * 零 CPU 且 wire 更小。本测试钉住：只压可压类型、跳过小文件与
 * 已压缩文件、.gz 内容可解压还原、收益为负时不产出。
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { precompressDir, shouldPrecompress } from "./precompress-static.mjs";

const DIRS: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "navhub-precompress-"));
  DIRS.push(d);
  return d;
}
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

describe("shouldPrecompress", () => {
  it("压 js/css/svg/json/html，跳过图片/字体/已压缩与小文件", () => {
    expect(shouldPrecompress("a.js", 5000)).toBe(true);
    expect(shouldPrecompress("a.css", 5000)).toBe(true);
    expect(shouldPrecompress("a.svg", 5000)).toBe(true);
    expect(shouldPrecompress("a.png", 5000)).toBe(false);
    expect(shouldPrecompress("a.woff2", 5000)).toBe(false);
    expect(shouldPrecompress("a.js.gz", 5000)).toBe(false);
    expect(shouldPrecompress("a.js.br", 5000)).toBe(false);
    expect(shouldPrecompress("a.js", 100)).toBe(false);
  });
});

describe("precompressDir", () => {
  it("生成可还原的 .gz 并报告收益，跳过不可压文件", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "chunks"));
    const js = "export const x = '" + "a".repeat(5000) + "';\n";
    writeFileSync(join(dir, "chunks", "app.js"), js);
    writeFileSync(join(dir, "logo.png"), Buffer.alloc(5000, 7));
    const result = precompressDir(dir);
    expect(result.files).toBe(1);
    expect(result.savedBytes).toBeGreaterThan(0);
    const gz = readFileSync(join(dir, "chunks", "app.js.gz"));
    expect(gunzipSync(gz).toString()).toBe(js);
    expect(existsSync(join(dir, "logo.png.gz"))).toBe(false);
    // Brotli 预压缩（2026-12-24）：.br 与 .gz 同批产出，nginx 装
    // brotli 模块后 brotli_static 直出；未装模块时 .br 只是闲置文件。
    const br = readFileSync(join(dir, "chunks", "app.js.br"));
    expect(brotliDecompressSync(br).toString()).toBe(js);
    expect(existsSync(join(dir, "logo.png.br"))).toBe(false);
  });

  it("不可压内容收益为负时不产出 .gz", async () => {
    const dir = tempDir();
    const { randomBytes } = await import("node:crypto");
    writeFileSync(join(dir, "rand.js"), randomBytes(4096));
    const result = precompressDir(dir);
    expect(result.files).toBe(0);
    expect(existsSync(join(dir, "rand.js.gz"))).toBe(false);
    expect(existsSync(join(dir, "rand.js.br"))).toBe(false);
  });
});

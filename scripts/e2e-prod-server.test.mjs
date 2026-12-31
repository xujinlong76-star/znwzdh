/**
 * e2e-prod-server 构建期堆上限守卫（vitest 格式，进全量收集面）。
 *
 * R7 证伪（真实旧错）：playwright.config.ts 给服务端运行期封
 * NODE_OPTIONS=--max-old-space-size=2048（round10 防 OOM killer 静默杀
 * next-server），经 webServer.env 注入整个 webServer 进程；e2e-prod-server
 * 缺 BUILD_ID 时的内嵌 `next build` 原样继承 process.env，构建 type check
 * 吃 2048 上限必 heap OOM——2026-12-27 PR #1700 分片 1/2/3/8、#1691 分片
 * 1/8 日志实证（GC 在 ~2040MB 反复 Mark-Compact 后 FATAL ERROR，
 * webServer 起不来、用例一条没跑）。仓库构建堆口径是 4096
 * （scripts/ci-build-release.mjs、scripts/verify.mjs）。
 *
 * 口径：构建子进程 env 必须在 ...process.env 之后覆盖
 * NODE_OPTIONS=--max-old-space-size=4096（直接覆盖不追加，V8 多值取值
 * 不值得赌）；运行期 2048 封顶保持不动（不推翻 round10 防护）。
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverSrc = readFileSync(resolve(rootDir, "scripts/e2e-prod-server.mjs"), "utf8");
const configSrc = readFileSync(resolve(rootDir, "playwright.config.ts"), "utf8");

/** 内嵌构建 spawnSync 调用块（从构建命令到其 env 闭合）。 */
function buildCallBlock() {
  const start = serverSrc.indexOf("spawnSync('pnpm', ['--filter', 'navsphere', 'build']");
  expect(start, "e2e-prod-server 应有内嵌 next build 调用").toBeGreaterThanOrEqual(0);
  const end = serverSrc.indexOf("})", start);
  expect(end).toBeGreaterThan(start);
  return serverSrc.slice(start, end);
}

describe("e2e 构建期堆与运行期分离", () => {
  it("内嵌构建 env 在 ...process.env 之后覆盖 NODE_OPTIONS=4096", () => {
    const block = buildCallBlock();
    const spreadAt = block.indexOf("...process.env");
    const nodeOptionsAt = block.indexOf("NODE_OPTIONS");
    expect(spreadAt).toBeGreaterThanOrEqual(0);
    expect(nodeOptionsAt, "构建 env 必须显式覆盖 NODE_OPTIONS，不能继承运行期 2048").toBeGreaterThan(spreadAt);
    expect(block).toMatch(/NODE_OPTIONS:\s*'--max-old-space-size=4096'/);
    expect(block).not.toContain("--max-old-space-size=2048");
  });

  it("playwright.config 运行期封顶仍为 2048，不随构建一起放宽", () => {
    expect(configSrc).toContain("NODE_OPTIONS: '--max-old-space-size=2048'");
    expect(configSrc).not.toContain("--max-old-space-size=4096");
  });
});

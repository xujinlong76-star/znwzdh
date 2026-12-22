/**
 * 定时 POST 采集 workflow 的规范域名守卫。
 *
 * 背景（2026-12-18 实测）：canonical 仲裁为 www.58q8.com，apex 已 301 跳 www；
 * video-harvest / video-health-sweep 却硬要求 NAVHUB_SITE_URL=https://58q8.com
 * （apex），curl POST 不跟重定向，采集端点恒返回 301——video-harvest 104 次
 * 运行 0 成功，health-probe 的采集新鲜度检查因此永远 exit 1。
 * 守卫锁死：两个 workflow 只允许 www 规范域名，且不得出现 apex 硬要求。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOWS = ["video-harvest.yml", "video-health-sweep.yml"];

describe("定时采集 workflow 规范域名", () => {
  for (const name of WORKFLOWS) {
    const source = readFileSync(join(REPO_ROOT, ".github/workflows", name), "utf8");

    it(`${name} 只允许 www 规范域名`, () => {
      expect(source).toContain('if [ "${SITE%/}" != "https://www.58q8.com" ]; then');
      expect(source).toContain("vars.NAVHUB_SITE_URL 必须设置为 https://www.58q8.com");
    });

    it(`${name} 不得硬要求 apex（301 会让 POST 恒失败）`, () => {
      expect(source).not.toContain('!= "https://58q8.com"');
      expect(source).not.toContain("必须设置为 https://58q8.com");
    });
  }
});

describe("health-probe 默认探活地址规范域名", () => {
  // 2026-12-21 实测：仓库变量已改 www，但排队中的旧 run 携带创建时变量
  // 快照仍探 apex；变量被删/清空时 workflow 与脚本的默认回退也曾是 apex，
  // GET 跟随 301 虽能通，却与 www 规范口径不一致且掩盖变量丢失。
  it("workflow 与脚本默认回退均为 www，不得回退 apex", () => {
    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/health-probe.yml"), "utf8");
    const script = readFileSync(join(REPO_ROOT, "scripts/health-probe.mjs"), "utf8");
    expect(workflow).toContain("${HEALTH_PROBE_URL:-https://www.58q8.com/api/health}");
    expect(script).toContain('"https://www.58q8.com/api/health"');
    expect(workflow).not.toContain("https://58q8.com/api/health");
    expect(script).not.toContain("https://58q8.com/api/health");
  });
});

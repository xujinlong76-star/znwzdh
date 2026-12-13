/**
 * 第 33 轮复扫修复守卫（合并回归 F1/F2 + F4/F5）：
 * - F1：url-health/summary 的 summaries 判重/写入必须走 Object.hasOwn +
 *   setOwnRecordValue（合并 e838fc7a4 时 main 的 __proto__ 硬化被分支旧版覆盖）；
 *   裸读 `summaries[slug]` 对 __proto__/constructor/toString 返回原型链真值，
 *   条目被静默跳过；裸写对 __proto__ 不建 own 属性。
 * - F2：url-deep-diagnose 包外诊断必须要求 write/admin 凭据（C2-F2 残余修复
 *   在合并中丢失，read 档即可对任意外部 URL 发起服务端抓取 + 审计写入）。
 * - F4：asAuditPayload 进度数值必须 Number.isFinite 守卫后再钳制，
 *   非数值 cursor 产出 NaN 且 Math.min/max 不吸收，drain 循环可能空转。
 * - F5：url-health 任务 cancel/retry/enqueue 必须带逐包可见性门禁
 *   （与 GET 详情同口径），不可见/缺失包按「不存在」处理不泄漏存在性。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function src(rel: string): string {
  return readFileSync(join(root, rel), "utf8");
}

describe("第33轮 F1 summaries __proto__ 硬化", () => {
  const audit = src("apps/api/src/routes/plugin-audit.ts");

  it("判重走 Object.hasOwn，裸读真值判重不得残留", () => {
    expect(audit).toContain("Object.hasOwn(summaries, slug)");
    expect(audit).not.toContain("if (!slug || summaries[slug]) continue");
  });

  it("写入走 setOwnRecordValue，summaries 裸赋值不得残留", () => {
    expect(audit).toContain("function setOwnRecordValue");
    expect(audit).toContain("setOwnRecordValue(summaries, slug,");
    expect(audit).not.toMatch(/summaries\[slug\] = \{/);
  });
});

describe("第33轮 F2 包外深度诊断 write/admin 门禁", () => {
  const audit = src("apps/api/src/routes/plugin-audit.ts");

  it("包外诊断检查 scopes 含 write 或 admin", () => {
    const start = audit.indexOf('"/api/plugins/:slug/url-deep-diagnose"');
    expect(start).toBeGreaterThan(-1);
    const block = audit.slice(start, start + 4000);
    expect(block).toContain("诊断包外地址需要 write 或 admin 凭据");
    expect(block).toContain('scopes.includes("write")');
    expect(block).toContain('scopes.includes("admin")');
    // 门禁必须在审计写入与抓取之前：检查位置先于 audit( 定义
    expect(block.indexOf("诊断包外地址需要 write 或 admin 凭据")).toBeLessThan(
      block.indexOf("const audit ="),
    );
  });
});

describe("第33轮 F4 审计 payload 进度 NaN 守卫", () => {
  const queue = src("apps/api/src/audit-queue-service.ts");

  it("进度数值先 Number.isFinite 守卫再钳制（cursor/ok/blocked/suspicious/broken/attempt 同口径）", () => {
    const start = queue.indexOf("function asAuditPayload");
    expect(start).toBeGreaterThan(-1);
    const block = queue.slice(start, queue.indexOf("\n}\n", start));
    expect(block).toContain("Number.isFinite");
    expect(block).not.toContain("Math.floor(rawProgress.cursor ?? 0)");
    expect(block).not.toContain("Math.floor(p.attempt ?? 0)");
  });
});

describe("第33轮 F5 任务写面逐包可见性门禁", () => {
  const jobs = src("apps/api/src/routes/plugin-audit-jobs.ts");

  it("cancel/retry 在执行前查包可见性，不可见按任务不存在", () => {
    for (const marker of ['"/api/plugins/url-health/jobs/:id/cancel"', '"/api/plugins/url-health/jobs/:id/retry"']) {
      const start = jobs.indexOf(marker);
      expect(start).toBeGreaterThan(-1);
      const block = jobs.slice(start, start + 1600);
      expect(block).toContain("isPluginVisibleToCaller(ctx, request, plugin)");
      // 门禁必须在 queue.cancel/retry 执行之前
      const gateAt = block.indexOf("isPluginVisibleToCaller");
      const execAt = Math.max(block.indexOf("queue.cancel"), block.indexOf("queue.retry"));
      expect(gateAt).toBeLessThan(execAt);
    }
  });

  it("enqueue 先验插件存在且可见再入队", () => {
    const start = jobs.indexOf('"/api/plugins/url-health/jobs",');
    expect(start).toBeGreaterThan(-1);
    const block = jobs.slice(start, start + 2000);
    expect(block).toContain("isPluginVisibleToCaller(ctx, request, plugin)");
    expect(block.indexOf("isPluginVisibleToCaller")).toBeLessThan(block.indexOf("queue.enqueue"));
  });
});

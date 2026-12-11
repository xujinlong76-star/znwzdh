/**
 * 第 34 轮复扫修复守卫：F5 通用任务面绕过 + F3 入口必 400。
 *
 * 第 34 轮实证：url-health 路由本体已补逐包可见性门禁，但通用任务面
 * （POST/GET /api/jobs、/:id/cancel、/:id/retry、/:id、/:id/events）
 * 对 plugin_audit kind 毫无门禁——write 令牌可经通用入队绕过可见性
 * 与去重、伪造 payload 的 results/progress；read 令牌可枚举全部
 * 体检任务的 URL 清单；write 令牌可取消/重试他人包的任务。
 *
 * 修复口径：plugin_audit 只有一个合法入队口
 * （POST /api/plugins/url-health/jobs，服务端组装 payload + 可见性
 * 门禁 + 去重）；通用面入队直接拒绝并指路。通用读/取消/重试面
 * 对 plugin_audit 任务按逐包可见性门禁，不可见按「任务不存在」。
 *
 * F3：plugin_seed_sync 是 admin-scope kind，通用入队要求 confirm:true；
 * 管理台 needsConfirm 名单漏了它，入口点下去必 400。plugin_audit
 * 入口同样是坏按钮（裸入队缺 slug/urls 必 400，且通用面已拒绝该
 * kind），一并移除并登记有意排除。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const src = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("第34轮 F5 通用任务面 plugin_audit 门禁", () => {
  const jobs = src("apps/api/src/routes/jobs.ts");

  it("通用入队拒绝 plugin_audit 并指路 url-health 专用口", () => {
    const start = jobs.indexOf('"/api/jobs",');
    expect(start).toBeGreaterThan(-1);
    const block = jobs.slice(start, start + 3000);
    expect(block).toContain("PLUGIN_AUDIT_KIND");
    expect(block).toContain("/api/plugins/url-health/jobs");
    // 拒绝必须在 enqueueJob 之前
    expect(block.indexOf("PLUGIN_AUDIT_KIND")).toBeLessThan(block.indexOf("enqueueJob"));
  });

  it("cancel/retry/detail/events 对 plugin_audit 任务查逐包可见性", () => {
    expect(jobs).toContain("isPluginVisibleToCaller");
    for (const marker of ['"/api/jobs/:id/cancel"', '"/api/jobs/:id/retry"', '"/api/jobs/:id"', '"/api/jobs/:id/events"']) {
      const start = jobs.indexOf(marker);
      expect(start).toBeGreaterThan(-1);
      const block = jobs.slice(start, start + 1400);
      expect(block).toContain("pluginAuditJobVisible");
    }
  });

  it("任务列表过滤不可见的 plugin_audit 任务", () => {
    const start = jobs.indexOf('app.get("/api/jobs"');
    expect(start).toBeGreaterThan(-1);
    const block = jobs.slice(start, start + 2600);
    expect(block).toContain("PLUGIN_AUDIT_KIND");
    expect(block).toContain("isPluginVisibleToCaller");
  });
});

describe("第34轮 F3 管理台入口与 admin 门槛对齐", () => {
  const page = src("apps/web-overlay/src/app/admin/jobs/page.tsx");

  it("needsConfirm 覆盖全部 admin-scope 入口 kind", () => {
    const start = page.indexOf("const needsConfirm");
    expect(start).toBeGreaterThan(-1);
    const line = page.slice(start, page.indexOf("\n", start));
    for (const kind of ["purge_trash", "scheduled_backup", "tap_sync", "plugin_seed_sync"]) {
      expect(line).toContain(`'${kind}'`);
    }
  });

  it("KIND_CONFIG 不再有 plugin_audit 坏入口，排除登记在注释里", () => {
    const start = page.indexOf("const KIND_CONFIG");
    const body = page.slice(start, page.indexOf("const STATUS_MAP", start));
    expect(body).not.toMatch(/^  plugin_audit: \{$/m);
    expect(body).toContain("plugin_audit");
    expect(body).toContain("/api/plugins/url-health/jobs");
  });

  it("R3：favorite_ask_backfill 无裸入口（需 userId，自动入队），applyRetention 带 confirm", () => {
    const start = page.indexOf("const KIND_CONFIG");
    const body = page.slice(start, page.indexOf("const STATUS_MAP", start));
    expect(body).not.toMatch(/^  favorite_ask_backfill: \{$/m);
    expect(body).toContain("favorite_ask_backfill");
    const applyAt = page.indexOf("const applyRetention");
    expect(applyAt).toBeGreaterThan(-1);
    const applyBlock = page.slice(applyAt, applyAt + 1200);
    expect(applyBlock).toContain("confirm: true");
  });

  it("R4：crawl_moderate 排除理由写真实依据（采集运维专用触发面）", () => {
    const start = page.indexOf("const KIND_CONFIG");
    const body = page.slice(start, page.indexOf("const STATUS_MAP", start));
    expect(body).toContain("crawl_moderate");
    expect(body).toContain("采集运维");
  });
});

describe("第34轮 R1 MCP 任务面同口径门禁", () => {
  const mcpJobs = src("packages/mcp/src/handlers/jobs.ts");

  it("run_job 拒绝 plugin_audit 并指路专用面", () => {
    expect(mcpJobs).toContain("plugin_audit");
    expect(mcpJobs).toContain("/api/plugins/url-health/jobs");
    expect(mcpJobs.indexOf("plugin_audit")).toBeLessThan(mcpJobs.indexOf("enqueueJob"));
  });

  it("list_jobs 对 plugin_audit 任务按逐包可见性过滤", () => {
    const start = mcpJobs.indexOf("async list_jobs");
    expect(start).toBeGreaterThan(-1);
    const block = mcpJobs.slice(start);
    expect(block).toContain("plugin_audit");
    expect(block).toContain("ownerIdentity");
    expect(block).toContain("published");
  });
});

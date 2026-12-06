/**
 * B8：url-health 任务列表界面入口结构契约。
 *
 * 基底缺口（R12，02a6e737 实测）：任务 API（POST /jobs、GET /jobs、GET /jobs/:id、
 * cancel、retry）在 web-overlay 里除网关策略表外零引用——界面上没有任务列表入口。
 * 本文件锁住修复后的入口结构（与 admin-nav.test.ts 的孤儿页断言互补：那一个只
 * 断言「每个管理页都有静态链接」，这里断言列表页真的调分页接口、行真的链到详情、
 * 详情页真的支持取消/重试）：
 *   - 列表页调 GET /api/plugins/url-health/jobs?page=&limit=，有翻页按钮，
 *     行链到 /admin/plugin-health/jobs/[id]，有且仅有一个 h1「体检任务」；
 *   - 详情页按 id 取任务，含取消/重试操作；
 *   - 入口可见：侧边栏「插件市场」分组与 /admin/plugin-health 页头都有「体检任务」。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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

function readOverlay(rel: string): string {
  const p = join(ROOT, rel);
  if (!existsSync(p)) throw new Error("文件不存在: " + p);
  return readFileSync(p, "utf8");
}

describe("B8：url-health 任务列表界面入口", () => {
  it("列表页调分页接口、有翻页按钮、行链到详情页、有且仅有一个 h1", () => {
    const code = readOverlay("src/app/admin/plugin-health/jobs/page.tsx");
    expect(code).toContain("/api/plugins/url-health/jobs?page=");
    expect(code).toContain("limit=");
    expect(code).toContain("上一页");
    expect(code).toContain("下一页");
    expect(code).toContain("/admin/plugin-health/jobs/${job.id}");
    expect(code.match(/<h1\b/g) ?? []).toHaveLength(1);
    expect(code).toContain("体检任务");
  });

  it("详情页按 id 取任务、含取消与重试操作、有且仅有一个 h1", () => {
    const code = readOverlay("src/app/admin/plugin-health/jobs/[id]/page.tsx");
    expect(code).toContain("/api/plugins/url-health/jobs/${id}");
    expect(code).toContain("cancel");
    expect(code).toContain("retry");
    expect(code).toContain("取消任务");
    expect(code).toContain("重试任务");
    expect(code.match(/<h1\b/g) ?? []).toHaveLength(1);
    expect(code).toContain("任务详情");
  });

  it("入口可见：侧边栏插件市场分组与体检页头都有「体检任务」", () => {
    const nav = readOverlay("src/app/admin/AdminLayoutClient.tsx");
    expect(nav).toContain("体检任务");
    expect(nav).toContain("/admin/plugin-health/jobs");
    const header = readOverlay("src/app/admin/plugin-health/page.tsx");
    expect(header).toContain("体检任务");
    expect(header).toContain("/admin/plugin-health/jobs");
  });
});

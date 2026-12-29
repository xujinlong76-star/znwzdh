import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * /videos 面包屑守卫（2026-12-24，#844 fixall 02:17 周期）。
 *
 * 背景：枢纽页结构化数据全量审计实测，/videos 只有 ItemList
 * （2026-12-18 切片），无可见面包屑、无 BreadcrumbList；同级枢纽
 * /drama、/sites、/scenes、/collections 均有服务端 Breadcrumbs
 * 同源出可见 DOM + JSON-LD。本页足迹层断档，搜索结果拿不到
 * 面包屑层级展示。
 *
 * 锁的不变量：
 *   1. videos/page.tsx 服务端挂 Breadcrumbs（不是客户端 Trail，
 *      否则只有可见 DOM、没有 BreadcrumbList）；
 *   2. 足迹为 首页 > 视频教程中心，末级 path 自指 /videos
 *      （与 canonical、ItemList name 同名同源，不另起名字）；
 *   3. ItemList 挂载不被面包屑切片挤掉（两层结构化数据并存）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** 与 hub-breadcrumbs.test.ts 同款双候选解析：overlay 原位跑与 apps/web 镜像跑都能命中 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

describe("/videos 面包屑与 BreadcrumbList", () => {
  it("服务端 page 挂 Breadcrumbs（首页 > 视频教程中心）", () => {
    const src = overlayFile("src/app/videos/page.tsx");
    expect(src).toContain("import { Breadcrumbs } from '@/components/breadcrumbs'");
    expect(src).toContain("<Breadcrumbs");
    expect(src).toContain("{ label: '首页', path: '/' }");
    expect(src).toContain("{ label: '视频教程中心', path: '/videos' }");
  });

  it("ItemList JSON-LD 挂载保留（面包屑不挤掉视频清单层）", () => {
    const src = overlayFile("src/app/videos/page.tsx");
    expect(src).toContain("generateVideoItemListSchema(visibleVideos, origin, '视频教程中心')");
  });
});

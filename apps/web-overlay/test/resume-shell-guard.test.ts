/**
 * PPR resume 壳守卫（2026-12-12 首页截断事故）。
 *
 * 实测链：web cgroup OOM 重启循环中，首页 resume 响应截断在恰好
 * 1,572,864 B（1.5MiB，Content-Length 亦然，磁盘 index.html 1,719,915 B
 * 完整，/sites 2.35MB 完整）；/plugins、/videos 源站 500
 * （TypeError reading 'page' at responseGenerator，重启不恢复）；
 * 日志 PPR resume 槽位不匹配 digest 2647542899 高频。
 *
 * 根布局手写 <head> 是 cacheComponents 下已知的 resume 槽位错位触发面
 * （React 期望在该槽 resume <body> 却渲染出 <head>，回落客户端渲染并
 * 丢弃流式 SSR）；预绘脚本改放 <body> 首部同步执行，顺序与 CSP 哈希不变。
 * 同时首页首屏 SSR 分类 4→3 瘦身，把完整响应压回 1.5MiB 截断点之下留余量
 * （其余分类水合后懒挂载/按需取数，行为不变）。
 *
 * 内存/健康检查同批锁：compose web 限额与服务器紧急值 1024m 对齐、
 * heap 上限显式、healthcheck 断言 </html> 完整而非仅 200。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..", "..");

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

describe("resume 壳：根布局不手写 <head>", () => {
  it("layout.tsx 无手写 <head>/</head>，预绘脚本仍在且顺序不变", () => {
    const src = overlaySource("src/app/layout.tsx");
    expect(src).not.toMatch(/<head[\s>]/);
    expect(src).not.toContain("</head>");
    for (const id of ["theme-prepaint", "density-prepaint", "font-size-prepaint", "elder-mode-prepaint", "high-contrast-prepaint"]) {
      expect(src).toContain(id);
    }
    expect(src.slice(0, src.indexOf("density-prepaint"))).toContain("theme-prepaint");
    expect(src).toContain("PLUGIN_SHIELD_SCRIPT");
    // apple-touch-icon / GA preconnect 改走 metadata 与 React hoist 的 link
    expect(src).toContain("apple-touch-icon");
  });

  it("首页首屏 SSR 分类默认 ≤3（完整响应压回 1.5MiB 截断点之下）", () => {
    const src = overlaySource("src/app/page.tsx");
    const m = src.match(/HOME_INITIAL_SSR_CATEGORIES_DEFAULT = (\d+)/);
    expect(m).not.toBeNull();
    expect(Number(m?.[1])).toBeLessThanOrEqual(3);
    expect(Number(m?.[1])).toBeGreaterThan(0);
  });
});

describe("compose：web 内存限额与完整性健康检查", () => {
  const compose = readFileSync(resolve(ROOT, "docker/docker-compose.yml"), "utf8").replace(/\r\n/g, "\n");
  // 只认 web 自身的有效配置，不借用 api 的限额或注释里的历史值。
  const web = compose.match(/^  web:[ \t]*\n((?:    .*\n|\n)+)/m)?.[1].replace(/^ +#.*\n/gm, "");
  if (!web) throw new Error("未找到 compose 的 web 服务配置");

  it("web 容器限额 1024M，2 GiB 主机默认 heap 封顶 384 MiB", () => {
    // fb2d749c2：给 OS 页缓存留空间，收紧 heap 但保留 native/Buffer 的 RSS 余量。
    expect(web).toMatch(/^    mem_limit:\s*1024m\b/im);
    expect(web).toMatch(/^        limits:\s*\n          memory:\s*1024M\b/im);
    const environment = web.match(/^    environment:\n((?:      .*\n|\n)+)/m)?.[1];
    expect(environment).toMatch(/^      NODE_OPTIONS:\s*\$\{NAVHUB_WEB_NODE_OPTIONS:---max-old-space-size=384\}\s*$/m);
  });

  it("web healthcheck 断言 </html> 完整，不只看 200", () => {
    const healthcheck = web.match(/^    healthcheck:\n((?:      .*\n|\n)+)/m)?.[1];
    expect(healthcheck).toMatch(/^      test:.*grep\s+-q\s+['"]<\/html>['"]/m);
  });
});

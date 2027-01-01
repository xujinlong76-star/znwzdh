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
  const compose = readFileSync(resolve(ROOT, "docker/docker-compose.yml"), "utf8");

  it("web 服务限额 1024M + heap 上限显式（RSS 761MB 撞 768m 的教训）", () => {
    expect(compose).toContain("memory: 1024M");
    // 2026-12-26 fb2d749c 2GiB 内存预算有意收紧 heap 512→384（mem_limit 保持
    // 1024m 防 OOM 重演，scripts/prod-memory-budget.test.mjs 同钉 384）；
    // 本守卫此前未同步、误报 heap 封顶丢失。384 比 512 更紧，非放宽。
    expect(compose).toContain("--max-old-space-size=384");
  });

  it("web healthcheck 断言 </html> 完整，不只看 200", () => {
    const webAt = compose.indexOf("\n  web:");
    const web = compose.slice(webAt, compose.indexOf("\n  mcp:", webAt));
    expect(web).toContain("</html>");
    expect(web).toContain("healthcheck:");
  });
});

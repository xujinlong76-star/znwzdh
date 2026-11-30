/**
 * W3-01/W3-02/W3-03/W3-04（2026-11-30 代码修复第二波 R-D）定向回归。
 *
 * 背景：管理端 NavigationCard 链向的 5 个 `[id]` 页只在 `:3000` 旧镜像里
 * 存在，overlay 里没有，干净检出即 404；同时镜像里还残留 site-config
 * 三件套、死中间件与一条指向不存在的 /admin/resources/download 的菜单链。
 * 本文件锁住修复后的状态：5 页在 overlay、卡片跳转可达、恢复页不含死链、
 * 三件套与死中间件不在 overlay、菜单不再链死链。
 *
 * 与 admin-nav.test.ts 同款定位：测试从 apps/web/test（镜像）执行，
 * 按「路径里必须含 web-overlay」消歧到 overlay 事实源。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function overlaySrcDir(): string {
  const candidates = ["../src", "../../web-overlay/src"].map((rel) =>
    fileURLToPath(new URL(rel, import.meta.url)),
  );
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 的 src（候选：" + candidates.join(" | ") + "）");
  return hit;
}

const SRC = overlaySrcDir();
const APP = join(SRC, "app");

/** W3-01 恢复的 5 页（相对 overlay src 的路径） */
const RESTORED_PAGES = [
  "app/admin/navigation/[id]/page.tsx",
  "app/admin/navigation/[id]/categories/page.tsx",
  "app/admin/navigation/[id]/items/page.tsx",
  "app/admin/navigation/[id]/categories/[categoryId]/items/page.tsx",
  "app/admin/navigation/[id]/subcategory/[subId]/page.tsx",
];

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(p, out);
    else out.push(p);
  }
  return out;
}

/** page.tsx / route.ts 路径 → URL 路由（动态段原样保留） */
function toRoute(rel: string, strip: string): string {
  const clean = rel
    .replace(/\\/g, "/")
    .replace(new RegExp(`(^|/)${strip}\\.tsx?$`), "")
    .replace(/(^|\/)\([^)]+\)/g, "$1")
    .replace(/^\/+|\/+$/g, "");
  return clean === "" ? "/" : "/" + clean;
}

/** 模板字符串里的 ${...} 占位统一成动态段，便于与路由比对 */
function normalizeTemplate(target: string): string {
  return target.replace(/\$\{[^}]*\}/g, "[param]");
}

function resolves(target: string, routes: Set<string>): boolean {
  const norm = normalizeTemplate(target.split(/[?#]/)[0].replace(/\/+$/, "") || "/");
  if (routes.has(norm)) return true;
  const segments = norm.split("/").filter(Boolean);
  for (const route of routes) {
    const parts = route.split("/").filter(Boolean);
    if (parts.length !== segments.length) continue;
    if (parts.every((part, i) => part.startsWith("[") || part === segments[i])) return true;
  }
  return false;
}

const pageRoutes = new Set<string>();
const apiRoutes = new Set<string>();
for (const file of walkFiles(APP)) {
  const rel = relative(APP, file).replace(/\\/g, "/");
  if (/page\.tsx?$/.test(file)) pageRoutes.add(toRoute(rel, "page"));
  if (/\/route\.tsx?$/.test(file) || /^route\.tsx?$/.test(rel)) {
    apiRoutes.add(toRoute(rel, "route"));
  }
}

/** 从源码里抓 router.push / fetch 的字面目标 */
function linkTargets(source: string): string[] {
  const out: string[] = [];
  for (const re of [/router\.push\(`([^`]+)`\)/g, /router\.push\("([^"]+)"\)/g, /fetch\(`([^`]+)`\)/g, /fetch\("([^"]+)"\)/g]) {
    for (const m of source.matchAll(re)) out.push(m[1]);
  }
  return out;
}

describe("W3-01：管理端 [id] 5 页恢复进 overlay", () => {
  it("5 页文件都在 overlay 里", () => {
    const missing = RESTORED_PAGES.filter((rel) => !existsSync(join(SRC, rel)));
    expect(missing).toEqual([]);
  });

  it("NavigationCard 的两处跳转落到已存在的 overlay 路由", () => {
    const card = readFileSync(join(SRC, "app/admin/navigation/components/NavigationCard.tsx"), "utf8");
    const targets = linkTargets(card).filter((t) => t.startsWith("/admin/"));
    expect(targets).toEqual([
      "/admin/navigation/${item.id}/categories",
      "/admin/navigation/${item.id}/items",
    ]);
    const dead = targets.filter((t) => !resolves(t, pageRoutes));
    expect(dead).toEqual([]);
  });

  it("恢复的 5 页不含指向不存在路由的跳转与请求", () => {
    const dead: string[] = [];
    for (const rel of RESTORED_PAGES) {
      const source = readFileSync(join(SRC, rel), "utf8");
      for (const target of linkTargets(source)) {
        if (target.startsWith("/admin/") && !resolves(target, pageRoutes)) {
          dead.push(`${rel}: ${target}`);
        }
        if (target.startsWith("/api/") && !resolves(target, apiRoutes)) {
          dead.push(`${rel}: ${target}`);
        }
      }
    }
    expect(dead).toEqual([]);
  });

  it("恢复页不声明 edge runtime（与 overlay 视频 [id] 兄弟页一致）", () => {
    const withEdge = RESTORED_PAGES.filter((rel) =>
      readFileSync(join(SRC, rel), "utf8").includes("export const runtime = 'edge'"),
    );
    expect(withEdge).toEqual([]);
  });
});

describe("W3-02：管理端菜单不再链向不存在的下载页", () => {
  it("AdminLayoutClient 不含 /admin/resources/download", () => {
    const client = readFileSync(join(SRC, "app/admin/AdminLayoutClient.tsx"), "utf8");
    expect(client).not.toContain("/admin/resources/download");
  });
});

describe("W3-03：site-config 三件套已死", () => {
  it("三件套文件不在 overlay 里", () => {
    const trio = [
      "app/api/site-config/route.ts",
      "components/site-provider.tsx",
      "components/dynamic-metadata.tsx",
    ];
    expect(trio.filter((rel) => existsSync(join(SRC, rel)))).toEqual([]);
  });

  it("overlay 源码无任何对三件套的引用", () => {
    const hits: string[] = [];
    for (const file of walkFiles(SRC)) {
      if (!/\.(ts|tsx)$/.test(file) || file.includes("/registry/")) continue;
      const source = readFileSync(file, "utf8");
      if (source.includes("api/site-config") || source.includes("site-provider") || source.includes("dynamic-metadata")) {
        hits.push(relative(SRC, file).replace(/\\/g, "/"));
      }
    }
    expect(hits).toEqual([]);
  });
});

describe("W3-04：死中间件已死", () => {
  it("app/middleware.ts 不在 overlay 里", () => {
    expect(existsSync(join(SRC, "app/middleware.ts"))).toBe(false);
  });

  it("真守卫在 proxy.ts（matcher 覆盖 /admin/:path*）", () => {
    const proxy = readFileSync(join(SRC, "proxy.ts"), "utf8");
    expect(proxy).toContain("/admin/:path*");
  });
});

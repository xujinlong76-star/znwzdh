#!/usr/bin/env node
/**
 * 从枢纽源码生成「路由 → scope」清单，供 web 网关做能力判决与覆盖率守卫。
 *
 * 为什么生成而不是手写：枢纽有 200+ 条路由，手写清单必然漏。枢纽在注册时已经
 * 用 `config.scope` 声明了 public/read/write/admin（缺省 public），这里把那份
 * 声明原样搬过来；`--check` 在 CI 里校验生成物是否过期，新增路由若没重新生成，
 * 网关的策略测试会先失败，而不是让一条管理路由静默变成匿名可达。
 *
 * 用法：
 *   node scripts/gen-hub-route-policy.mjs           # 写入 apps/web-overlay/src/lib/hub-route-policy.generated.ts
 *   node scripts/gen-hub-route-policy.mjs --check   # 只校验，过期则退出 1
 */
import { readFileSync, readdirSync, writeFileSync, existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// W946：由脚本自身位置定位仓库根，禁止 resolve(".") 依赖 cwd（scripts/ 下跑 --check 曾 ENOENT）
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROUTES_DIR = join(ROOT, "apps", "api", "src", "routes");
const OUT = join(ROOT, "apps", "web-overlay", "src", "lib", "hub-route-policy.generated.ts");
const CHECK = process.argv.includes("--check");

const METHODS = "get|post|put|patch|delete";

/** 返回 [{method, path, scope, file}]；解析不到的注册直接抛错，避免静默漏项。 */
export function extractRoutes() {
  const out = [];
  // 递归收集目录下的全部 .ts 文件
  const walkTs = (dir) => {
    const list = [];
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) list.push(...walkTs(full));
      else if (ent.name.endsWith(".ts")) list.push(full);
    }
    return list;
  };
  // routes/ 之外还有少量路由注册在 server.ts（openapi / docs），漏掉会让网关默认拒绝它们
  const sources = [
    ...walkTs(ROUTES_DIR),
    ...readdirSync(join(ROOT, "apps", "api", "src"))
      .filter((f) => f.endsWith(".ts"))
      .map((f) => join(ROOT, "apps", "api", "src", f)),
  ];
  for (const file of sources) {
    const src = readFileSync(file, "utf8");
    const relFile = file.replace(join(ROOT, "apps", "api", "src") + "\\", "").replace(join(ROOT, "apps", "api", "src") + "/", "");
    const re = new RegExp(`app\\.(${METHODS})\\(`, "g");
    const hits = [...src.matchAll(re)];
    hits.forEach((m, i) => {
      const start = m.index + m[0].length;
      const end = i + 1 < hits.length ? hits[i + 1].index : src.length;
      const chunk = src.slice(start, end);
      // `app.post(` 与路径之间可能夹 JSDoc 注释（DS1204-B1：两条 url-health
      // 路由曾因此被静默漏掉）。跳过前导空白与注释再取路径字符串。
      const pathMatch = chunk.match(/^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*"([^"]+)"/);
      if (!pathMatch || !pathMatch[1].startsWith("/api/")) return;
      // scope 一定写在路由配置里、且早于 handler 主体；取第一个声明即可
      const scopeMatch = chunk.match(/scope:\s*"([a-z]+)"/);
      out.push({
        method: m[1].toUpperCase(),
        path: pathMatch[1],
        scope: scopeMatch ? scopeMatch[1] : "public",
        file: relFile,
      });
    });
    // app.route({ method, url, config }) 形态（better-auth catch-all 与
    // auth-nh/session）：method 可为字符串或字符串数组，逐方法展开登记。
    for (const m of src.matchAll(/app\.route\(\s*\{/g)) {
      const chunk = src.slice(m.index, m.index + 4000);
      const urlMatch = chunk.match(/url:\s*"([^"]+)"/);
      if (!urlMatch || !urlMatch[1].startsWith("/api/")) continue;
      const scopeMatch = chunk.match(/scope:\s*"([a-z]+)"/);
      const scope = scopeMatch ? scopeMatch[1] : "public";
      const arrayMatch = chunk.match(/method:\s*\[([^\]]+)\]/);
      const singleMatch = chunk.match(/method:\s*"([A-Za-z]+)"/);
      const methods = arrayMatch
        ? [...arrayMatch[1].matchAll(/"([A-Za-z]+)"/g)].map((x) => x[1].toUpperCase())
        : singleMatch
          ? [singleMatch[1].toUpperCase()]
          : [];
      if (methods.length === 0) {
        throw new Error(`[gen-hub-route-policy] ${relFile} 有 app.route 注册但解析不到 method（url=${urlMatch[1]}）`);
      }
      for (const method of methods) out.push({ method, path: urlMatch[1], scope, file: relFile });
    }
  }
  // 同一 method+path 重复登记：scope 一致则去重，冲突直接抛错（两处注册
  // 声明不同 scope 时网关判决会随排序漂移，必须人工裁决而不是静默取一）。
  const byKey = new Map();
  for (const r of out) {
    const key = `${r.method} ${r.path}`;
    const prev = byKey.get(key);
    if (prev && prev.scope !== r.scope) {
      throw new Error(`[gen-hub-route-policy] ${key} 在 ${prev.file} 与 ${r.file} 声明了不同 scope（${prev.scope} vs ${r.scope}）`);
    }
    if (!prev) byKey.set(key, r);
  }
  return [...byKey.values()];
}

const KNOWN = new Set(["public", "read", "write", "admin"]);

// 把路由策略渲染成生成的 .ts 文件文本（按 path/method 排序，含「自动生成请勿手改」头）
export function render(routes) {
  const sorted = [...routes].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  const lines = sorted.map(
    (r) => `  { method: ${JSON.stringify(r.method)}, path: ${JSON.stringify(r.path)}, scope: ${JSON.stringify(r.scope)} },`,
  );
  return `/**
 * 自动生成，请勿手改。来源：apps/api/src/routes/*.ts 的 config.scope 声明。
 * 重新生成：node scripts/gen-hub-route-policy.mjs
 */
export type HubRouteScope = "public" | "read" | "write" | "admin";

export interface HubRouteEntry {
  method: string;
  path: string;
  scope: HubRouteScope;
}

export const HUB_ROUTES: readonly HubRouteEntry[] = [
${lines.join("\n")}
];
`;
}

// 仅在作为 CLI 直接执行时读写生成物；被测试 import 时保持纯函数，避免副作用掩盖漂移
const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  const routes = extractRoutes();
  const unknown = routes.filter((r) => !KNOWN.has(r.scope));
  if (unknown.length) {
    console.error("[gen-hub-route-policy] 发现未知 scope：");
    for (const r of unknown) console.error(`  ${r.method} ${r.path} -> ${r.scope} (${r.file})`);
    process.exit(1);
  }
  if (routes.length < 150) {
    console.error(`[gen-hub-route-policy] 只解析到 ${routes.length} 条路由，低于预期（>150），解析规则可能失效`);
    process.exit(1);
  }
  const next = render(routes);
  if (CHECK) {
    const prev = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
    if (prev !== next) {
      console.error("[gen-hub-route-policy] 生成物已过期：请运行 node scripts/gen-hub-route-policy.mjs");
      process.exit(1);
    }
    console.log(`[gen-hub-route-policy] OK（${routes.length} 条路由）`);
  } else {
    writeFileSync(OUT, next, "utf8");
    console.log(`[gen-hub-route-policy] 写入 ${routes.length} 条路由 -> ${OUT}`);
  }
}

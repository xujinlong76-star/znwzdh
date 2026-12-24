#!/usr/bin/env node
/**
 * 从枢纽源码生成「路由 → scope」清单，供 web 网关做能力判决与覆盖率守卫。
 *
 * 为什么生成而不是手写：枢纽有 200+ 条路由，手写清单必然漏。枢纽在注册时已经
 * 用 `config.scope` 声明了 public/read/write/admin（缺省 public），这里把那份
 * 声明原样搬过来；`--check` 在 CI 里校验生成物是否过期，新增路由若没重新生成，
 * 网关的策略测试会先失败，而不是让一条管理路由静默变成匿名可达。
 *
 * 解析口径（网关缺口 3，线144 定版）：注册形态解析不到（变量/单引号/反引号
 * 路径）或字面量非 /api/ 时直接抛错，绝不静默跳过——静默跳过等于网关清单
 * 缺项、该路由经网关被默认拒绝且无人知晓。真有非 /api 路由须登记
 * NON_API_ROUTE_EXEMPTIONS 豁免（带 why），豁免条目无对应真实注册同样抛错
 * （双向防残留）。注释里的注册示例靠剥注释解决，不登记豁免。
 *
 * 用法：
 *   node scripts/gen-hub-route-policy.mjs           # 写入 apps/web-overlay/src/lib/hub-route-policy.generated.ts
 *   node scripts/gen-hub-route-policy.mjs --check   # 只校验，过期则退出 1
 */
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(".");
const CHECK = process.argv.includes("--check");

const METHODS = "get|post|put|patch|delete";

/**
 * 非 /api/ 路由豁免清单：{method, path, file, why}，file 为相对
 * apps/api/src 的路径（如 "routes/health.ts" 或顶层 "server.ts"）。
 * 空集起步；登记时 why 必须写明该路由为何不进网关清单。
 */
export const NON_API_ROUTE_EXEMPTIONS = [];

/**
 * 剥掉 // 与 /* *\/ 注释，注释字符替换为空格、保留换行与偏移，
 * 使后续正则的行号与片段位置不漂移。
 *
 * 字符串/模板串/正则感知的状态机：字符串内的 https://、模板串内的 /*、
 * 正则字面量内的 // 都不是注释，不得误剥（误剥会把其后的真路由一起吞掉）。
 * 模板串 ${} 插值内可嵌套字符串/模板串/注释，按栈处理。
 * 边界：正则与除法的区分靠「前一个有效 token」启发式（标识符/数字/)] 之后
 * 的 / 判除法，其余判正则），与主流词法器的上下文判据同口径；极端形态
 * （如 `}` 后紧跟除法）可能误判，误判后果是把后续 // 当正则内容保留、
 * 注释示例可能被当注册抛错——响亮失败而非静默漏项，可接受。
 */
export function stripComments(src) {
  const out = src.split("");
  const blank = (i) => {
    if (out[i] !== "\n") out[i] = " ";
  };
  // 模式栈之外的状态：code/string/template/regex/line/block
  let mode = "code";
  let quote = "";
  let regexInClass = false;
  // 模板插值 ${} 的花括号深度栈：进入插值压 0，{ 递增，} 递减，
  // 深度为 0 时的 } 结束插值、回到模板串模式。
  const interpDepths = [];
  // 上一个有效 token（判正则/除法用）：字符与标识符词
  let prevChar = "";
  let prevWord = "";
  let word = "";
  const regexAllowed = () => {
    if (["return", "typeof", "case", "delete", "void", "in", "instanceof", "new", "yield", "await"].includes(prevWord)) return true;
    if (prevChar === "") return true;
    return "(,=:[!&|?{};+-*%<>^~".includes(prevChar);
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const next = src[i + 1] ?? "";
    if (mode === "line") {
      if (c === "\n") mode = "code";
      else blank(i);
      continue;
    }
    if (mode === "block") {
      blank(i);
      if (c === "*" && next === "/") {
        blank(i + 1);
        i++;
        mode = "code";
      }
      continue;
    }
    if (mode === "string") {
      if (c === "\\") i++;
      else if (c === quote || c === "\n") {
        mode = "code";
        prevChar = quote;
        prevWord = "";
        word = "";
      }
      continue;
    }
    if (mode === "template") {
      if (c === "\\") i++;
      else if (c === "`") {
        mode = "code";
        prevChar = "`";
        prevWord = "";
        word = "";
      } else if (c === "$" && next === "{") {
        interpDepths.push(0);
        mode = "code";
        prevChar = "{";
        prevWord = "";
        word = "";
        i++;
      }
      continue;
    }
    if (mode === "regex") {
      if (c === "\\") i++;
      else if (c === "[") regexInClass = true;
      else if (c === "]") regexInClass = false;
      else if ((c === "/" && !regexInClass) || c === "\n") {
        mode = "code";
        prevChar = "/";
        prevWord = "";
        word = "";
      }
      continue;
    }
    // code 模式
    if (c === "/" && next === "/") {
      blank(i);
      blank(i + 1);
      i++;
      mode = "line";
      continue;
    }
    if (c === "/" && next === "*") {
      blank(i);
      blank(i + 1);
      i++;
      mode = "block";
      continue;
    }
    if (c === '"' || c === "'") {
      mode = "string";
      quote = c;
      continue;
    }
    if (c === "`") {
      mode = "template";
      continue;
    }
    if (c === "/" && regexAllowed()) {
      mode = "regex";
      regexInClass = false;
      continue;
    }
    if (c === "{" && interpDepths.length > 0) interpDepths[interpDepths.length - 1]++;
    if (c === "}" && interpDepths.length > 0) {
      if (interpDepths[interpDepths.length - 1] === 0) {
        interpDepths.pop();
        mode = "template";
        continue;
      }
      interpDepths[interpDepths.length - 1]--;
    }
    if (/[A-Za-z_$]/.test(c) || (word && /[0-9]/.test(c))) {
      word += c;
    } else {
      if (word) prevWord = word;
      word = "";
      if (!/\s/.test(c)) {
        prevChar = c;
        if (!/[0-9]/.test(c)) prevWord = "";
      }
    }
  }
  return out.join("");
}

/**
 * 返回 [{method, path, scope, file}]；解析不到的注册直接抛错，避免静默漏项。
 * root 为仓库根（默认 cwd，供 CLI 用；测试传夹具根），exemptions 为
 * 非 /api/ 豁免清单（默认 NON_API_ROUTE_EXEMPTIONS）。
 */
export function extractRoutes(root = ROOT, exemptions = NON_API_ROUTE_EXEMPTIONS) {
  for (const ex of exemptions) {
    if (!ex.method || !ex.path || !ex.file || !String(ex.why ?? "").trim()) {
      throw new Error(
        `[gen-hub-route-policy] 豁免条目不完整（method/path/file/why 均必填且 why 非空）：${JSON.stringify(ex)}`,
      );
    }
  }
  const usedExemptions = new Set();
  const matchExemption = (method, path, relFile) => {
    const idx = exemptions.findIndex(
      (ex) => ex.method.toUpperCase() === method && ex.path === path && ex.file === relFile,
    );
    if (idx >= 0) usedExemptions.add(idx);
    return idx >= 0;
  };
  const fail = (relFile, label, snippet, reason) => {
    throw new Error(
      `[gen-hub-route-policy] ${relFile} ${label} ${reason}：${snippet}；` +
        `修法：路径改双引号 /api/ 字面量，或在 NON_API_ROUTE_EXEMPTIONS 登记豁免（method/path/file/why）`,
    );
  };
  const snippetOf = (src, index) => src.slice(index, index + 80).replace(/\s+/g, " ").trim();

  const apiSrcDir = join(root, "apps", "api", "src");
  const routesDir = join(apiSrcDir, "routes");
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
    ...walkTs(routesDir),
    ...readdirSync(apiSrcDir)
      .filter((f) => f.endsWith(".ts"))
      .map((f) => join(apiSrcDir, f)),
  ];
  for (const file of sources) {
    // 先剥注释：注释里的 app.get("...") 示例不是注册，不得提取也不得抛错；
    // 剥后 JSDoc 夹注变空格，路径正则只需跳过前导空白（DS1204-B1 形态仍覆盖）。
    const src = stripComments(readFileSync(file, "utf8"));
    const relFile = relative(apiSrcDir, file).split(sep).join("/");
    const re = new RegExp(`app\\.(${METHODS})\\(`, "g");
    const hits = [...src.matchAll(re)];
    hits.forEach((m, i) => {
      const start = m.index + m[0].length;
      const end = i + 1 < hits.length ? hits[i + 1].index : src.length;
      const chunk = src.slice(start, end);
      const method = m[1].toUpperCase();
      const pathMatch = chunk.match(/^\s*"([^"]+)"/);
      if (!pathMatch) {
        fail(relFile, `app.${m[1]}`, snippetOf(src, m.index), "路径解析不到（变量/单引号/反引号/模板串均不登记）");
      }
      if (!pathMatch[1].startsWith("/api/")) {
        if (!matchExemption(method, pathMatch[1], relFile)) {
          fail(relFile, `app.${m[1]}`, snippetOf(src, m.index), `非 /api/ 路径 ${pathMatch[1]} 未登记豁免`);
        }
        return;
      }
      // scope 一定写在路由配置里、且早于 handler 主体；取第一个声明即可
      const scopeMatch = chunk.match(/scope:\s*"([a-z]+)"/);
      out.push({
        method,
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
      if (!urlMatch) {
        fail(relFile, "app.route", snippetOf(src, m.index), "url 解析不到（缺失/单引号/反引号/模板串均不登记）");
      }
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
      if (!urlMatch[1].startsWith("/api/")) {
        for (const method of methods) {
          if (!matchExemption(method, urlMatch[1], relFile)) {
            fail(relFile, "app.route", snippetOf(src, m.index), `非 /api/ 路径 ${urlMatch[1]}（${method}）未登记豁免`);
          }
        }
        continue;
      }
      const scopeMatch = chunk.match(/scope:\s*"([a-z]+)"/);
      const scope = scopeMatch ? scopeMatch[1] : "public";
      for (const method of methods) out.push({ method, path: urlMatch[1], scope, file: relFile });
    }
  }
  // 豁免双向防残留：登记了却没有对应真实注册的条目是过期登记，抛错点名，
  // 否则清单会慢慢堆满死豁免、真新路由撞上旧豁免被静默放行。
  const stale = exemptions.filter((_, idx) => !usedExemptions.has(idx));
  if (stale.length > 0) {
    throw new Error(
      `[gen-hub-route-policy] 豁免条目无对应真实注册（残留登记，请删除）：${stale
        .map((ex) => `${ex.method} ${ex.path} (${ex.file})`)
        .join("、")}`,
    );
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
function render(routes) {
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

// 主入口守卫：import 本模块（测试）不执行生成；CLI 行为/退出码/文案不变。
const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const OUT = join(ROOT, "apps", "web-overlay", "src", "lib", "hub-route-policy.generated.ts");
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

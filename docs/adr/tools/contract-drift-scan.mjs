// contract-drift-scan.mjs
// 契约漂移实测脚本：路由注册(A) vs REST 契约生成物(B) vs Hub 路由策略生成物(C)
// 运行：node docs/adr/tools/contract-drift-scan.mjs
// 只读，不写生成物；输出差集 JSON 到 docs/adr/tools/ 下（docs/adr/** 边界内）
// 事实源口径与仓库内门禁一致：
//   - 路由注册 = apps/api/src/routes/** + apps/api/src/server.ts 顶层 .ts 的 app.<method>( 与 app.route({ 形态
//   - REST 契约 = apps/web-overlay/src/lib/rest-contracts.generated.ts 的 RestContractRoutes 路由键
//   - Hub 策略  = apps/web-overlay/src/lib/hub-route-policy.generated.ts 的 HUB_ROUTES 条目
// 说明：REST 契约键用 {id}/{slug} 花括号参数，Hub 策略用 :id/:slug 冒号参数 —— 二者是同一 URL 模板的两种写法，
// 对账时先把冒号参数归一为花括号（与 rest-responses.ts 绑定表同源），再求集合差。

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(".");
const API_SRC = join(ROOT, "apps", "api", "src");
const ROUTES_DIR = join(API_SRC, "routes");
const REST_GEN = join(ROOT, "apps", "web-overlay", "src", "lib", "rest-contracts.generated.ts");
const HUB_GEN = join(ROOT, "apps", "web-overlay", "src", "lib", "hub-route-policy.generated.ts");
const OUT_JSON = join(ROOT, "docs", "adr", "tools", "contract-drift-diff.json");

/** 冒号参数归一为花括号参数："GET /api/sites/:id" -> "GET /api/sites/{id}" */
function normalize(key) {
  const idx = key.indexOf(" ");
  const method = key.slice(0, idx);
  const path = key.slice(idx + 1).replace(/:[A-Za-z0-9_-]+/g, (m) => `{${m.slice(1)}}`);
  return `${method} ${path}`;
}

/** 静态提取路由注册（A）：与 gen-hub-route-policy.mjs 同源规则 */
function extractStaticRoutes() {
  const out = [];
  const walkTs = (dir) => {
    const list = [];
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) list.push(...walkTs(full));
      else if (ent.name.endsWith(".ts")) list.push(full);
    }
    return list;
  };
  const sources = [
    ...walkTs(ROUTES_DIR),
    ...readdirSync(API_SRC).filter((f) => f.endsWith(".ts")).map((f) => join(API_SRC, f)),
  ];
  for (const file of sources) {
    const src = readFileSync(file, "utf8");
    const rel = file.replace(API_SRC + "\\", "").replace(API_SRC + "/", "");
    const mre = /app\.(get|post|put|patch|delete)\(/g;
    let m;
    const hits = [...src.matchAll(mre)];
    hits.forEach((hit, i) => {
      const start = hit.index + hit[0].length;
      const end = i + 1 < hits.length ? hits[i + 1].index : src.length;
      const chunk = src.slice(start, end);
      const pathMatch = chunk.match(/^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*"([^"]+)"/);
      if (!pathMatch || !pathMatch[1].startsWith("/api/")) return;
      const scopeMatch = chunk.match(/scope:\s*"([a-z]+)"/);
      out.push({ method: hit[1].toUpperCase(), path: pathMatch[1], scope: scopeMatch ? scopeMatch[1] : "public", file: rel });
    });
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
        : singleMatch ? [singleMatch[1].toUpperCase()] : [];
      for (const method of methods) out.push({ method, path: urlMatch[1], scope, file: rel });
    }
  }
  // 去重（scope 冲突抛错，与门禁一致）
  const byKey = new Map();
  for (const r of out) {
    const key = `${r.method} ${r.path}`;
    const prev = byKey.get(key);
    if (prev && prev.scope !== r.scope) {
      throw new Error(`[contract-drift] ${key} scope 冲突（${prev.file}=${prev.scope} vs ${r.file}=${r.scope}）`);
    }
    if (!prev) byKey.set(key, r);
  }
  return [...byKey.values()];
}

/** 从 REST 契约生成物提取路由键（B）：RestContractRoutes 花括号参数 */
function extractRestContractRoutes() {
  const text = readFileSync(REST_GEN, "utf8");
  const start = text.indexOf("export interface RestContractRoutes");
  if (start < 0) throw new Error("rest-contracts.generated.ts 无 RestContractRoutes");
  const body = text.slice(start);
  const keys = [];
  for (const m of body.matchAll(/^  "((GET|POST|PUT|PATCH|DELETE) [^"]+)"/gm)) {
    keys.push(m[1]);
  }
  return keys;
}

/** 从 Hub 策略生成物提取路由键（C）：HUB_ROUTES 冒号参数 */
function extractHubPolicyRoutes() {
  const text = readFileSync(HUB_GEN, "utf8");
  const keys = [];
  for (const m of text.matchAll(/\{ method: "([^"]+)", path: "([^"]+)", scope: "([^"]+)" \}/g)) {
    keys.push({ key: `${m[1]} ${m[2]}`, scope: m[3] });
  }
  return keys;
}

function diff(aSet, bSet, aLabel, bLabel) {
  const onlyA = [...aSet].filter((k) => !bSet.has(k)).sort();
  const onlyB = [...bSet].filter((k) => !aSet.has(k)).sort();
  const both = [...aSet].filter((k) => bSet.has(k)).length;
  return { onlyA, onlyB, both };
}

const staticRoutes = extractStaticRoutes();
// 统一归一：static 路由也用花括号参数，与 REST/Hub 对账口径一致
const staticKeys = new Set(staticRoutes.map((r) => normalize(`${r.method} ${r.path}`)));
const staticScope = new Map(staticRoutes.map((r) => [normalize(`${r.method} ${r.path}`), r.scope]));

const restKeys = extractRestContractRoutes();
const restKeySet = new Set(restKeys);
const restNormSet = new Set(restKeys.map(normalize));

const hubRoutes = extractHubPolicyRoutes();
const hubKeySet = new Set(hubRoutes.map((r) => r.key));
const hubNormSet = new Set(hubRoutes.map((r) => normalize(r.key)));
const hubScope = new Map(hubRoutes.map((r) => [normalize(r.key), r.scope]));

const restVsStatic = diff(restNormSet, staticKeys, "REST", "静态");
const hubVsStatic = diff(hubNormSet, staticKeys, "Hub", "静态");
const restVsHub = diff(restNormSet, hubNormSet, "REST", "Hub");

// scope 一致性：静态 vs Hub（静态未登记 scope 视为 public）
const scopeDiff = [];
for (const r of staticRoutes) {
  const norm = normalize(`${r.method} ${r.path}`);
  const hScope = hubScope.get(norm);
  if (hScope && hScope !== r.scope) scopeDiff.push({ key: norm, staticScope: r.scope, hubScope: hScope });
}

const report = {
  collectedAt: new Date().toISOString(),
  staticRoutesCount: staticRoutes.length,
  restContractKeysCount: restKeys.length,
  hubPolicyKeysCount: hubRoutes.length,
  diff: {
    restVsStatic,
    hubVsStatic,
    restVsHub,
  },
  scopeMismatch: scopeDiff,
};

writeFileSync(OUT_JSON, JSON.stringify(report, null, 2), "utf8");

const fmtList = (arr, label) =>
  arr.length === 0 ? `  无\n` : arr.map((k) => `  ${label} 有而对方无： ${k}\n`).join("");

let out = "";
out += `契约漂移实测报告\n`;
out += `================\n`;
out += `采集时刻：${report.collectedAt}\n`;
out += `静态路由注册(A)：${staticRoutes.length} 条\n`;
out += `REST 契约生成物(B)：${restKeys.length} 条\n`;
out += `Hub 策略生成物(C)：${hubRoutes.length} 条\n\n`;
out += `【A vs B】REST 契约与静态路由注册\n`;
out += `  共集：${restVsStatic.both}\n`;
out += `  仅在 REST、静态无（静态漏注册 或 契约残留）：\n${fmtList(restVsStatic.onlyA, "  REST")}`;
out += `  仅在静态、REST 无（契约未绑定该路由）：\n${fmtList(restVsStatic.onlyB, "  静态")}`;
out += `\n【A vs C】Hub 策略与静态路由注册\n`;
out += `  共集：${hubVsStatic.both}\n`;
out += `  仅在 Hub、静态无（提取器盲区或残留）：\n${fmtList(hubVsStatic.onlyA, "  Hub")}`;
out += `  仅在静态、Hub 无（网关会 deny 的路由）：\n${fmtList(hubVsStatic.onlyB, "  静态")}`;
out += `\n【B vs C】REST 契约与 Hub 策略互相\n`;
out += `  共集：${restVsHub.both}\n`;
out += `  仅在 REST、Hub 无：\n${fmtList(restVsHub.onlyA, "  REST")}`;
out += `  仅在 Hub、REST 无：\n${fmtList(restVsHub.onlyB, "  Hub")}`;
out += `\n【scope 一致性】静态声明 vs Hub 策略（两者同为 public/read/write/admin 语义）\n`;
out += scopeDiff.length === 0
  ? `  无 scope 不一致\n`
  : scopeDiff.map((s) => `  静态 ${s.staticScope} ≠ Hub ${s.hubScope}：${s.key}\n`).join("");
out += `\n差集 JSON 已写入：${OUT_JSON}\n`;

process.stdout.write(out);

#!/usr/bin/env node
/**
 * 页面载荷预算门禁：关键页 HTML 总字节 + RSC flight 字节。
 *
 * 为什么单独一份：bundle-budget.json 盯首屏 JS，html-budget.mjs 盯首页/
 * 预渲染产物最大值；/tags 把 2,646 条标签全字段塞进 flight、sitemap
 * 32% 是搜索引擎忽略的 changefreq/priority——这类「文档本身膨胀」
 * 两份旧门禁都看不见（2026-12-14 成熟度评估 E 线实测）。
 *
 * 用法：
 *   node scripts/check-page-payload-budget.mjs --base-url=https://www.58q8.com
 *   node scripts/check-page-payload-budget.mjs --dir=<落盘目录>   # 文件名见预算表 file 字段
 *   追加 --json 输出机器可读结果；--budget=<path> 覆盖预算表（测试用）。
 *
 * 口径：未压缩字节（fetch 自动解压 / 文件原始字节）。缺文件、非 200、
 * HTML 不以 </html> 结尾（截断）一律失败，不静默放行。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { measureFlightBytes } from "./lib/html-flight.mjs";

const args = process.argv.slice(2);
const valueOf = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const jsonOut = args.includes("--json");
const baseUrl = valueOf("base-url");
const dir = valueOf("dir");
const budgetPath =
  valueOf("budget") ??
  join(dirname(fileURLToPath(import.meta.url)), "page-payload-budget.json");

if (!baseUrl && !dir) {
  console.error("✖ 需要 --base-url=<origin> 或 --dir=<落盘目录>");
  process.exit(1);
}

const budget = JSON.parse(readFileSync(resolve(budgetPath), "utf8"));
const routes = budget.routes ?? {};
if (Object.keys(routes).length === 0) {
  console.error("✖ 预算表 routes 为空");
  process.exit(1);
}

async function loadRoute(route, spec) {
  if (dir) {
    const path = join(resolve(dir), spec.file);
    if (!existsSync(path)) return { route, error: `缺文件 ${spec.file}` };
    return { route, text: readFileSync(path, "utf8") };
  }
  const url = new URL(route, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) return { route, error: `HTTP ${res.status}` };
  return { route, text: await res.text() };
}

const results = [];
for (const [route, spec] of Object.entries(routes)) {
  let loaded;
  try {
    loaded = await loadRoute(route, spec);
  } catch (err) {
    loaded = { route, error: String(err?.message ?? err) };
  }
  if (loaded.error) {
    results.push({ route, ok: false, error: loaded.error });
    continue;
  }
  const bytes = Buffer.byteLength(loaded.text, "utf8");
  const flightBytes = route.endsWith(".xml")
    ? null
    : measureFlightBytes(loaded.text).bytes;
  const complete = route.endsWith(".xml")
    ? loaded.text.includes("</urlset>")
    : /<\/html>\s*$/i.test(loaded.text);
  const over = [];
  if (bytes > spec.maxBytes) over.push(`bytes ${bytes} > ${spec.maxBytes}`);
  if (
    spec.maxFlightBytes != null &&
    flightBytes != null &&
    flightBytes > spec.maxFlightBytes
  ) {
    over.push(`flight ${flightBytes} > ${spec.maxFlightBytes}`);
  }
  if (!complete) over.push("文档不完整（疑似截断）");
  results.push({
    route,
    bytes,
    flightBytes,
    maxBytes: spec.maxBytes,
    maxFlightBytes: spec.maxFlightBytes ?? null,
    ok: over.length === 0,
    ...(over.length ? { error: over.join("; ") } : {}),
  });
}

const ok = results.every((r) => r.ok);
if (jsonOut) {
  console.log(JSON.stringify({ ok, results }, null, 2));
} else {
  for (const r of results) {
    console.log(
      r.ok
        ? `✓ ${r.route} ${r.bytes} B${r.flightBytes != null ? ` (flight ${r.flightBytes} B)` : ""} / 预算 ${r.maxBytes} B`
        : `✖ ${r.route} ${r.error}${r.bytes != null ? `（实测 ${r.bytes} B）` : ""}`,
    );
  }
}
process.exit(ok ? 0 : 1);
